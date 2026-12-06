import { createRemoteJWKSet, jwtVerify } from 'jose';

import { type ExchangedKey, json } from '../src/http.js';
import type { Logger } from '../src/log.js';

/** The part of a Durable Object's storage a KeyKeeper uses. */
export interface KeyStorage {
  get<T = string>(key: string): Promise<T | undefined>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface KeeperConfig {
  /** Where sporty-portal serves POST /v1/portal/connector-key, https://api.statpad.dev. */
  portalUrl: string;
  /** The secret this server authenticates to sporty-portal with. A Worker secret. */
  serviceToken: string;
  /** 32 random bytes, base64, that encrypt the stored key. A Worker secret. */
  secret: string;
  logger: Logger;
  /** For tests. */
  fetch?: typeof fetch;
}

/** A user's connector key, or why there is none. Plain data, so it crosses a Durable Object call. */
export type KeyOutcome = { apiKey: string } | { status: number; error: string; description: string; retryAfter?: number };

const SLOT = 'key';

/**
 * Keeps one user's connector key: the API key sporty-portal issues for the user's
 * OAuth-connected MCP clients, which this server holds and never returns to a client. One
 * Durable Object per user runs it, so the key is read and replaced in one place: concurrent
 * first calls share one issuance, and a rejection only drops the key it was about.
 */
export class KeyKeeper {
  #pending: Promise<KeyOutcome> | undefined;
  readonly #cipher: Promise<CryptoKey>;

  constructor(
    private readonly storage: KeyStorage,
    private readonly config: KeeperConfig,
  ) {
    this.#cipher = importKey(config.secret);
  }

  /** The user's key, issued by sporty-portal on first use. */
  async key(user: string): Promise<KeyOutcome> {
    if (this.#pending) return this.#pending;
    const stored = await this.#read(user);
    if (stored) return { apiKey: stored };
    this.#pending ??= this.#issue(user).finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  /** Drops apiKey, which Statpad rejected, unless a newer key has replaced it already. */
  async reject(user: string, apiKey: string): Promise<void> {
    if ((await this.#read(user)) !== apiKey) return;
    await this.storage.delete(SLOT);
    this.config.logger('info', 'connector key rejected', { user });
  }

  async #read(user: string): Promise<string | undefined> {
    const stored = await this.storage.get(SLOT);
    return stored ? decrypt(await this.#cipher, stored, user) : undefined;
  }

  async #issue(user: string): Promise<KeyOutcome> {
    const stored = await this.#read(user);
    if (stored) return { apiKey: stored };
    const outcome = await issue(this.config, user);
    if ('apiKey' in outcome) {
      await this.storage.put(SLOT, await encrypt(await this.#cipher, outcome.apiKey, user));
      this.config.logger('info', 'connector key issued', { user });
    }
    return outcome;
  }
}

async function issue(config: KeeperConfig, user: string): Promise<KeyOutcome> {
  let response: Response;
  try {
    response = await (config.fetch ?? fetch)(`${config.portalUrl}/v1/portal/connector-key`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.serviceToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    config.logger('warn', 'connector key request failed', { user, error: error instanceof Error ? error.name : 'unknown' });
    return unavailable();
  }
  const body = (await response.json().catch(() => undefined)) as { secret?: unknown; detail?: unknown; code?: unknown } | undefined;
  if (response.status === 201 && typeof body?.secret === 'string') return { apiKey: body.secret };
  if (response.status === 403 || response.status === 409) {
    return {
      status: 403,
      error: 'access_denied',
      description: typeof body?.detail === 'string' ? `Statpad can't connect this account: ${body.detail}` : "Statpad can't connect this account. Contact support.",
    };
  }
  config.logger('error', 'connector key refused', { user, status: response.status, code: typeof body?.code === 'string' ? body.code : undefined });
  return unavailable();
}

function unavailable(): KeyOutcome {
  return {
    status: 503,
    error: 'temporarily_unavailable',
    description: 'Statpad could not set up access for this sign-in. Try again in a few seconds.',
    retryAfter: 5,
  };
}

export interface ExchangeConfig {
  /** The Clerk instance's issuer, https://clerk.statpad.dev, the authorization server. */
  issuer: string;
  /** This server's URL, the audience every access token must name. */
  resource: string;
  /** The challenge an invalid token gets, naming this server's resource metadata. */
  challenge: string;
  /** The keeper of a user's connector key. */
  keeper: (user: string) => { key(user: string): Promise<KeyOutcome>; reject(user: string, apiKey: string): Promise<void> };
  /** For tests. */
  jwks?: Parameters<typeof jwtVerify>[1];
}

/**
 * Turns a Clerk OAuth access token issued for this server into the user's connector key. The
 * token is verified here and goes nowhere else: sporty-portal only learns the user id, from a
 * request this server authenticates with its own service token.
 */
export function connectorExchange(config: ExchangeConfig): (token: string) => Promise<ExchangedKey | Response> {
  const jwks = config.jwks ?? createRemoteJWKSet(new URL(`${config.issuer}/.well-known/jwks.json`));
  return async (token) => {
    let user: string;
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: config.issuer,
        audience: config.resource,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub'],
      });
      if (!payload.sub) throw new Error('no subject');
      user = payload.sub;
    } catch {
      return json(
        401,
        { error: 'invalid_token', error_description: 'The access token is invalid or expired. Sign in to Statpad again.' },
        { 'WWW-Authenticate': config.challenge },
      );
    }
    const keeper = config.keeper(user);
    const outcome = await keeper.key(user);
    if ('apiKey' in outcome) {
      const apiKey = outcome.apiKey;
      return { apiKey, rejected: () => keeper.reject(user, apiKey) };
    }
    return json(
      outcome.status,
      { error: outcome.error, error_description: outcome.description },
      outcome.retryAfter ? { 'Retry-After': String(outcome.retryAfter) } : {},
    );
  };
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
