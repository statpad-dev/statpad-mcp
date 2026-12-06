import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

import { connectorExchange, type KeyStore } from '../worker/connector.js';
import { TEST_KEY } from './helpers/stub.js';

const ISSUER = 'https://clerk.test';
const RESOURCE = 'https://mcp.test/mcp';
const PORTAL = 'https://api.test';
const CHALLENGE = 'Bearer realm="statpad", resource_metadata="https://mcp.test/.well-known/oauth-protected-resource/mcp"';
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

let signer: CryptoKey;
let stranger: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signer = pair.privateKey;
  stranger = (await generateKeyPair('RS256')).privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }] });
});

function token(claims: JWTPayload = {}, key: CryptoKey = signer): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer((claims.iss as string | undefined) ?? ISSUER)
    .setAudience((claims.aud as string | undefined) ?? RESOURCE)
    .setSubject((claims.sub as string | undefined) ?? 'user_1')
    .setIssuedAt()
    .setExpirationTime((claims.exp as number | undefined) ?? '1h')
    .sign(key);
}

function setup(portal: (request: Request) => Response | Promise<Response> = () => issued(TEST_KEY)) {
  const store = new Map<string, string>();
  const keys: KeyStore = {
    get: async (k) => store.get(k) ?? null,
    put: async (k, v) => void store.set(k, v),
    delete: async (k) => void store.delete(k),
  };
  const calls: Request[] = [];
  const logs: string[] = [];
  const exchange = connectorExchange({
    issuer: ISSUER,
    resource: RESOURCE,
    portalUrl: PORTAL,
    keys,
    secret: SECRET,
    jwks,
    challenge: CHALLENGE,
    logger: (level, message, fields) => logs.push(JSON.stringify({ level, message, ...fields })),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      return portal(request);
    },
  });
  return { exchange, store, calls, logs };
}

function issued(secret: string): Response {
  return Response.json({ key: { id: 'k', name: 'MCP connector', connector: true }, secret }, { status: 201 });
}

describe('connector exchange', () => {
  it('issues a connector key once per user, keeps it encrypted and reuses it', async () => {
    const { exchange, store, calls, logs } = setup();
    const access = await token();
    const first = await exchange(access);
    expect(first).not.toBeInstanceOf(Response);
    expect((first as { apiKey: string }).apiKey).toBe(TEST_KEY);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe(`${PORTAL}/v1/portal/connector-key`);
    expect(calls[0]!.headers.get('Authorization')).toBe(`Bearer ${access}`);

    expect([...store.keys()]).toEqual(['connector:user_1']);
    const sealed = store.get('connector:user_1')!;
    expect(sealed).not.toContain(TEST_KEY);
    expect(atob(sealed)).not.toContain(TEST_KEY);

    const second = await exchange(await token());
    expect((second as { apiKey: string }).apiKey).toBe(TEST_KEY);
    expect(calls).toHaveLength(1);
    expect(logs.join('\n')).not.toContain(TEST_KEY);
    expect(logs.join('\n')).not.toContain(access);
  });

  it('forgets a rejected key and issues a new one on the next call', async () => {
    let n = 0;
    const { exchange, store, calls } = setup(() => issued(n++ === 0 ? TEST_KEY : TEST_KEY.replace('AbCd', 'WxYz')));
    const first = (await exchange(await token())) as { apiKey: string; rejected: () => Promise<void> };
    await first.rejected();
    expect(store.size).toBe(0);
    const second = (await exchange(await token())) as { apiKey: string };
    expect(second.apiKey).toBe(TEST_KEY.replace('AbCd', 'WxYz'));
    expect(calls).toHaveLength(2);
  });

  it("won't decrypt a stored key under another user", async () => {
    const { exchange, store, calls } = setup();
    await exchange(await token({ sub: 'user_1' }));
    store.set('connector:user_2', store.get('connector:user_1')!);
    await exchange(await token({ sub: 'user_2' }));
    expect(calls).toHaveLength(2);
  });

  const invalid: { name: string; token: () => Promise<string> }[] = [
    { name: 'for another audience', token: () => token({ aud: 'https://app.statpad.dev' }) },
    { name: 'from another issuer', token: () => token({ iss: 'https://clerk.other' }) },
    { name: 'that has expired', token: () => token({ exp: Math.floor(Date.now() / 1000) - 60 }) },
    { name: 'signed by another key', token: () => token({}, stranger) },
    { name: 'that is not a JWT', token: async () => 'oat_opaque' },
  ];
  for (const test of invalid) {
    it(`refuses a token ${test.name} without calling the portal`, async () => {
      const { exchange, calls } = setup();
      const response = (await exchange(await test.token())) as Response;
      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(401);
      expect(((await response.json()) as { error: string }).error).toBe('invalid_token');
      expect(response.headers.get('WWW-Authenticate')).toBe(
        'Bearer realm="statpad", error="invalid_token", resource_metadata="https://mcp.test/.well-known/oauth-protected-resource/mcp"',
      );
      expect(calls).toHaveLength(0);
    });
  }

  const portalFailures: { name: string; portal: () => Response; status: number; error: string }[] = [
    { name: 'refuses the sign-in', portal: () => new Response(null, { status: 401 }), status: 401, error: 'invalid_token' },
    { name: 'says the account is suspended', portal: () => new Response(null, { status: 403 }), status: 403, error: 'access_denied' },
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
      const { exchange, store } = setup(test.portal);
      const response = (await exchange(await token())) as Response;
      expect(response.status).toBe(test.status);
      expect(((await response.json()) as { error: string }).error).toBe(test.error);
      expect(store.size).toBe(0);
    });
  }
});
