import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

import { connectorExchange, KeyKeeper, type KeyOutcome, type KeyStorage } from '../worker/connector.js';
import { TEST_KEY } from './helpers/stub.js';

const ISSUER = 'https://clerk.test';
const RESOURCE = 'https://mcp.test/mcp';
const PORTAL = 'https://api.test';
const SERVICE_TOKEN = 'service-token-for-tests';
const CHALLENGE = 'Bearer realm="statpad", error="invalid_token", resource_metadata="https://mcp.test/.well-known/oauth-protected-resource/mcp"';
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const OTHER_KEY = TEST_KEY.replace('AbCd', 'WxYz');

let signer: CryptoKey;
let stranger: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signer = pair.privateKey;
  stranger = (await generateKeyPair('RS256')).privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }] });
});

function token(claims: JWTPayload = {}, key: CryptoKey = signer, omit: string[] = []): Promise<string> {
  const jwt = new SignJWT({ ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt();
  if (!omit.includes('iss')) jwt.setIssuer((claims.iss as string | undefined) ?? ISSUER);
  if (!omit.includes('aud')) jwt.setAudience((claims.aud as string | undefined) ?? RESOURCE);
  if (!omit.includes('sub')) jwt.setSubject((claims.sub as string | undefined) ?? 'user_1');
  if (!omit.includes('exp')) jwt.setExpirationTime((claims.exp as number | undefined) ?? '1h');
  return jwt.sign(key);
}

function memory(): KeyStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async <T>(k: string) => map.get(k) as T | undefined,
    put: async (k, v) => void map.set(k, v),
    delete: async (k) => map.delete(k),
  };
}

function issued(secret: string): Response {
  return Response.json({ key: { id: 'k', name: 'MCP connector', connector: true }, secret }, { status: 201 });
}

/** One keeper per user, as one Durable Object per user would be. */
function setup(portal: (request: Request) => Response | Promise<Response> = () => issued(TEST_KEY)) {
  const calls: Request[] = [];
  const logs: string[] = [];
  const storages = new Map<string, ReturnType<typeof memory>>();
  const keepers = new Map<string, KeyKeeper>();
  const keeper = (user: string) => {
    if (!keepers.has(user)) {
      storages.set(user, memory());
      keepers.set(
        user,
        new KeyKeeper(storages.get(user)!, {
          portalUrl: PORTAL,
          serviceToken: SERVICE_TOKEN,
          secret: SECRET,
          logger: (level, message, fields) => logs.push(JSON.stringify({ level, message, ...fields })),
          fetch: async (input, init) => {
            const request = new Request(input, init);
            calls.push(request.clone());
            return portal(request);
          },
        }),
      );
    }
    return keepers.get(user)!;
  };
  const exchange = connectorExchange({ issuer: ISSUER, resource: RESOURCE, challenge: CHALLENGE, jwks, keeper });
  return { exchange, keeper, storages, calls, logs };
}

describe('connector exchange', () => {
  it('asks the portal for the user with its own service token, never the access token', async () => {
    const { exchange, storages, calls, logs } = setup();
    const access = await token();
    const first = await exchange(access);
    expect((first as { apiKey: string }).apiKey).toBe(TEST_KEY);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe(`${PORTAL}/v1/portal/connector-key`);
    expect(calls[0]!.headers.get('Authorization')).toBe(`Bearer ${SERVICE_TOKEN}`);
    expect(await calls[0]!.json()).toEqual({ user: 'user_1' });

    const sealed = storages.get('user_1')!.map.get('key')!;
    expect(sealed).not.toContain(TEST_KEY);
    expect(atob(sealed)).not.toContain(TEST_KEY);

    const second = await exchange(await token());
    expect((second as { apiKey: string }).apiKey).toBe(TEST_KEY);
    expect(calls).toHaveLength(1);
    const logged = logs.join('\n');
    expect(logged).not.toContain(TEST_KEY);
    expect(logged).not.toContain(access);
    expect(logged).not.toContain(SERVICE_TOKEN);
  });

  it('shares one issuance between concurrent first calls', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let n = 0;
    const { exchange, calls } = setup(async () => {
      await gate;
      return issued(n++ === 0 ? TEST_KEY : OTHER_KEY);
    });
    const tokens = await Promise.all([token(), token(), token()]);
    const pending = Promise.all(tokens.map((t) => exchange(t)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const results = (await pending) as { apiKey: string }[];
    expect(results.map((r) => r.apiKey)).toEqual([TEST_KEY, TEST_KEY, TEST_KEY]);
    expect(calls).toHaveLength(1);
  });

  it('drops a rejected key and issues a new one on the next call', async () => {
    let n = 0;
    const { exchange, storages, calls } = setup(() => issued(n++ === 0 ? TEST_KEY : OTHER_KEY));
    const first = (await exchange(await token())) as { apiKey: string; rejected: () => Promise<void> };
    await first.rejected!();
    expect(storages.get('user_1')!.map.size).toBe(0);
    const second = (await exchange(await token())) as { apiKey: string };
    expect(second.apiKey).toBe(OTHER_KEY);
    expect(calls).toHaveLength(2);
  });

  it('keeps a newer key when a late rejection names an older one', async () => {
    const { keeper } = setup(() => issued(OTHER_KEY));
    const k = keeper('user_1');
    expect(await k.key('user_1')).toEqual({ apiKey: OTHER_KEY });
    await k.reject('user_1', TEST_KEY);
    expect(await k.key('user_1')).toEqual({ apiKey: OTHER_KEY });
  });

  it("won't decrypt a stored key under another user", async () => {
    const { keeper, storages, calls } = setup();
    await keeper('user_1').key('user_1');
    keeper('user_2');
    storages.get('user_2')!.map.set('key', storages.get('user_1')!.map.get('key')!);
    expect(await keeper('user_2').key('user_2')).toEqual({ apiKey: TEST_KEY });
    expect(calls).toHaveLength(2);
    expect(await calls[1]!.json()).toEqual({ user: 'user_2' });
  });

  const invalid: { name: string; token: () => Promise<string> }[] = [
    { name: 'for another audience', token: () => token({ aud: 'https://app.statpad.dev' }) },
    { name: 'from another issuer', token: () => token({ iss: 'https://clerk.other' }) },
    { name: 'that has expired', token: () => token({ exp: Math.floor(Date.now() / 1000) - 60 }) },
    { name: 'without an expiry', token: () => token({}, signer, ['exp']) },
    { name: 'without a subject', token: () => token({}, signer, ['sub']) },
    { name: 'signed by another key', token: () => token({}, stranger) },
    { name: 'that is not a JWT', token: async () => 'oat_opaque' },
  ];
  for (const test of invalid) {
    it(`refuses a token ${test.name} with the challenge, without calling the portal`, async () => {
      const { exchange, calls } = setup();
      const response = (await exchange(await test.token())) as Response;
      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(401);
      expect(((await response.json()) as { error: string }).error).toBe('invalid_token');
      expect(response.headers.get('WWW-Authenticate')).toBe(CHALLENGE);
      expect(calls).toHaveLength(0);
    });
  }

  const portalFailures: { name: string; portal: () => Response; status: number; error: string; detail?: string }[] = [
    {
      name: 'says the account is suspended',
      portal: () => Response.json({ code: 'account_suspended', detail: 'This account is suspended. Contact support.' }, { status: 403 }),
      status: 403,
      error: 'access_denied',
      detail: 'This account is suspended.',
    },
    {
      name: 'finds the email in use',
      portal: () => Response.json({ code: 'email_in_use', detail: 'An account with this email address already exists.' }, { status: 409 }),
      status: 403,
      error: 'access_denied',
      detail: 'already exists',
    },
    { name: 'refuses the service token', portal: () => new Response(null, { status: 401 }), status: 503, error: 'temporarily_unavailable' },
    { name: 'fails', portal: () => new Response(null, { status: 500 }), status: 503, error: 'temporarily_unavailable' },
    { name: 'answers without a secret', portal: () => Response.json({}, { status: 201 }), status: 503, error: 'temporarily_unavailable' },
    {
      name: 'is unreachable',
      portal: () => {
        throw new TypeError('fetch failed');
      },
      status: 503,
      error: 'temporarily_unavailable',
    },
  ];
  for (const test of portalFailures) {
    it(`stores nothing when the portal ${test.name}`, async () => {
      const { exchange, storages } = setup(test.portal);
      const response = (await exchange(await token())) as Response;
      expect(response.status).toBe(test.status);
      const body = (await response.json()) as { error: string; error_description: string };
      expect(body.error).toBe(test.error);
      if (test.detail) expect(body.error_description).toContain(test.detail);
      if (test.status === 503) expect(response.headers.get('Retry-After')).toBe('5');
      expect(storages.get('user_1')!.map.size).toBe(0);
    });
  }

  it('retries issuance after a failure', async () => {
    let fail = true;
    const { keeper } = setup(() => (fail ? new Response(null, { status: 500 }) : issued(TEST_KEY)));
    const outcome: KeyOutcome = await keeper('user_1').key('user_1');
    expect('apiKey' in outcome).toBe(false);
    fail = false;
    expect(await keeper('user_1').key('user_1')).toEqual({ apiKey: TEST_KEY });
  });
});
