import { createRemoteJWKSet, jwtVerify } from 'jose';

import { type ExchangedKey, json } from '../src/http.js';
import type { Logger } from '../src/log.js';

/** The part of a KV namespace the exchange uses. */
export interface KeyStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ConnectorConfig {
  /** The Clerk instance's issuer, https://clerk.statpad.dev, the authorization server. */
  issuer: string;
  /** This server's URL, the audience every access token must name. */
  resource: string;
  /** Where sporty-portal serves POST /v1/portal/connector-key, https://api.statpad.dev. */
  portalUrl: string;
  /** The connector keys, encrypted, by Clerk user id. */
  keys: KeyStore;
  /** 32 random bytes, base64, that encrypt the stored keys. A Worker secret. */
  secret: string;
  /** For tests. */
  fetch?: typeof fetch;
  jwks?: Parameters<typeof jwtVerify>[1];
  logger: Logger;
  /** The 401 challenge, with this server's resource metadata. */
  challenge: string;
}

/**
 * Turns a Clerk OAuth access token issued for this server into the API key the tools call
 * Statpad with: the user's connector key, which sporty-portal issues and this server keeps,
 * AES-GCM encrypted in KV. The key never goes to the MCP client, and the access token never goes
 * to the Statpad API.
 */
export function connectorExchange(config: ConnectorConfig): (token: string) => Promise<ExchangedKey | Response> {
  const jwks = config.jwks ?? createRemoteJWKSet(new URL(`${config.issuer}/.well-known/jwks.json`));
  const doFetch = config.fetch ?? fetch;
  const cipher = importKey(config.secret);

  return async (token) => {
    let user: string;
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer: config.issuer, audience: config.resource, algorithms: ['RS256'] });
      if (!payload.sub) throw new Error('no subject');
      user = payload.sub;
    } catch {
      return json(
        401,
        { error: 'invalid_token', error_description: 'The access token is invalid or expired. Sign in to Statpad again.' },
        { 'WWW-Authenticate': config.challenge.replace('realm="statpad"', 'realm="statpad", error="invalid_token"') },
      );
    }
    const slot = `connector:${user}`;
    const stored = await config.keys.get(slot);
    let apiKey = stored ? await decrypt(await cipher, stored, user) : undefined;
    if (!apiKey) {
      const issued = await issue(doFetch, config.portalUrl, token);
      if (issued instanceof Response) return issued;
      apiKey = issued;
      await config.keys.put(slot, await encrypt(await cipher, apiKey, user));
      config.logger('info', 'connector key issued', { user });
    }
    return {
      apiKey,
      rejected: async () => {
        await config.keys.delete(slot);
        config.logger('info', 'connector key rejected', { user });
      },
    };
  };
}

async function issue(doFetch: typeof fetch, portalUrl: string, token: string): Promise<string | Response> {
  let response: Response;
  try {
    response = await doFetch(`${portalUrl}/v1/portal/connector-key`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return unavailable();
  }
  if (response.status === 201) {
    const body = (await response.json().catch(() => undefined)) as { secret?: unknown } | undefined;
    return typeof body?.secret === 'string' ? body.secret : unavailable();
  }
  if (response.status === 401) {
    return json(401, { error: 'invalid_token', error_description: 'Statpad did not accept this sign-in. Sign in to Statpad again.' });
  }
  if (response.status === 403) {
    return json(403, { error: 'access_denied', error_description: 'This Statpad account is suspended. Contact support.' });
  }
  return unavailable();
}

function unavailable(): Response {
  return json(503, { error: 'temporarily_unavailable', error_description: 'Statpad could not set up access for this sign-in. Try again in a few seconds.' }, { 'Retry-After': '5' });
}

async function importKey(secret: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error('CONNECTOR_KEY_SECRET must be 32 bytes, base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** iv (12 bytes) then ciphertext, base64. The user id is the additional data, so a value can't move between users. */
async function encrypt(key: CryptoKey, plaintext: string, user: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(user) }, key, new TextEncoder().encode(plaintext));
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), 12);
  return btoa(String.fromCharCode(...out));
}

async function decrypt(key: CryptoKey, stored: string, user: string): Promise<string | undefined> {
  try {
    const raw = Uint8Array.from(atob(stored), (c) => c.charCodeAt(0));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: new TextEncoder().encode(user) },
      key,
      raw.slice(12),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return undefined;
  }
}
