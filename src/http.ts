import { createMcpHandler } from '@modelcontextprotocol/server';

import { isWellFormedApiKey } from './key.js';
import { type Logger, silentLogger } from './log.js';
import { createStatpadMcpServer } from './server.js';

export interface StatpadHttpOptions {
  /** @default 'https://api.statpad.dev' */
  baseUrl?: string | undefined;
  /** The fetch the Statpad client uses, for tests and proxies. */
  fetch?: typeof fetch | undefined;
  now?: () => Date;
  logger?: Logger;
  /** How long one tool call may take. @default 10000 */
  timeoutMs?: number;
  /**
   * Accepts a bearer token that isn't a Statpad API key, such as an OAuth access token, by
   * exchanging it for the API key the tools call Statpad with. Return a Response to refuse the
   * token with it. Without this, only API keys are accepted.
   */
  exchange?: (token: string) => Promise<ExchangedKey | Response>;
  /**
   * The URL of this server's OAuth protected resource metadata (RFC 9728). Every 401 names it in
   * its WWW-Authenticate challenge, so a client can find where to sign in.
   */
  resourceMetadata?: string;
  /** Refuses requests sent over plain HTTP before reading their credential. @default false */
  requireHttps?: boolean;
}

/** The API key an exchanged token stands for. */
export interface ExchangedKey {
  apiKey: string;
  /** Called, and awaited, when Statpad answers 401 for apiKey, so a stored copy can be dropped. */
  rejected?: () => Promise<void>;
}

/** Serves one HTTP request to the MCP endpoint and resolves with its response. */
export type StatpadHttpHandler = (request: Request) => Promise<Response>;

/** Query parameters that look like a credential. A key in a URL ends up in logs and histories. */
const CREDENTIAL_PARAMS = new Set(['key', 'api_key', 'apikey', 'api-key', 'token', 'access_token', 'auth', 'authorization', 'statpad_api_key']);

const KEY_IN_URL =
  "Don't put a Statpad API key in the URL. Remove it from the query string, send it as Authorization: Bearer <key>, and revoke the key on the Keys page at https://app.statpad.dev, because URLs are logged.";
const PLAIN_HTTP = "This request used http://, which doesn't protect your credentials on the way. Use https:// instead.";

/** The MCP client id an API key request carries, as opposed to an exchanged token's. */
const API_KEY_CLIENT = 'statpad-api-key';

/**
 * Builds the remote entry: the tools of createStatpadMcpServer over Streamable HTTP, statelessly,
 * one server per request. Each request must carry the caller's own Statpad API key as
 * `Authorization: Bearer <key>`, or a token `exchange` turns into one. The key is sent only to
 * the Statpad API, so every tool call counts against the caller's plan, and a request without a
 * credential gets no data.
 */
export function createStatpadHttpHandler(options: StatpadHttpOptions = {}): StatpadHttpHandler {
  const log = options.logger ?? silentLogger;
  const challenge = (error?: 'invalid_token') =>
    ['Bearer realm="statpad"', error && `error="${error}"`, options.resourceMetadata && `resource_metadata="${options.resourceMetadata}"`]
      .filter(Boolean)
      .join(', ');
  const mcp = createMcpHandler(
    ({ authInfo }) => {
      const rejected = authInfo?.extra?.rejected as ExchangedKey['rejected'];
      return createStatpadMcpServer({
        apiKey: authInfo?.token ?? '',
        baseUrl: options.baseUrl,
        fetch: rejected ? watchRejection(options.fetch ?? fetch, rejected) : options.fetch,
        now: options.now,
        logger: log,
        transport: authInfo?.clientId === API_KEY_CLIENT ? 'http' : 'http-oauth',
        timeoutMs: options.timeoutMs,
      });
    },
    { onerror: (error) => log('warn', 'transport error', { error: error.name }) },
  );

  return async (request) => {
    const url = new URL(request.url);
    const inQuery = hasCredentialInQuery(url) ? KEY_IN_URL : undefined;
    if (options.requireHttps && url.protocol === 'http:') {
      return json(403, { error: 'invalid_request', error_description: [PLAIN_HTTP, inQuery].filter(Boolean).join(' ') });
    }
    if (inQuery) return json(400, { error: 'invalid_request', error_description: inQuery });
    const token = bearerToken(request.headers.get('Authorization'));
    if (token === undefined) {
      return json(
        401,
        {
          error: 'invalid_request',
          error_description: options.exchange
            ? 'This MCP server needs a Statpad sign-in or API key. Connect with OAuth, or send a key as Authorization: Bearer <key>. Create a key on the Keys page at https://app.statpad.dev.'
            : 'This MCP server needs a Statpad API key. Send it as Authorization: Bearer <key>. Create a key on the Keys page at https://app.statpad.dev.',
        },
        { 'WWW-Authenticate': challenge() },
      );
    }
    if (token.startsWith('sporty_') || !options.exchange) {
      if (!isWellFormedApiKey(token)) {
        return json(
          401,
          {
            error: 'invalid_token',
            error_description:
              "The bearer token isn't a Statpad API key. A key starts with sporty_ and is 67 characters long. Copy the whole key from the Keys page at https://app.statpad.dev.",
          },
          { 'WWW-Authenticate': challenge('invalid_token') },
        );
      }
      return mcp.fetch(request, { authInfo: { token, clientId: API_KEY_CLIENT, scopes: [] } });
    }
    const exchanged = await options.exchange(token);
    if (exchanged instanceof Response) return exchanged;
    return mcp.fetch(request, {
      authInfo: { token: exchanged.apiKey, clientId: 'statpad-oauth', scopes: [], extra: { rejected: exchanged.rejected } },
    });
  };
}

/** Calls rejected, and waits for it, when Statpad answers 401 for the key. */
function watchRejection(inner: typeof fetch, rejected: () => Promise<void>): typeof fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    if (response.status === 401) await rejected();
    return response;
  };
}

function hasCredentialInQuery(url: URL): boolean {
  for (const [name, value] of url.searchParams) {
    if (CREDENTIAL_PARAMS.has(name.toLowerCase()) || value.trim().startsWith('sporty_')) return true;
  }
  return false;
}

function bearerToken(header: string | null): string | undefined {
  const match = header?.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match?.[1];
}

/** A JSON response that is never cached, for errors the client reads. */
export function json(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}
