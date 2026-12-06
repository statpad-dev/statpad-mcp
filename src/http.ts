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
}

/** Serves one HTTP request to the MCP endpoint and resolves with its response. */
export type StatpadHttpHandler = (request: Request) => Promise<Response>;

/** Query parameters that look like a credential. A key in a URL ends up in logs and histories. */
const CREDENTIAL_PARAMS = new Set(['key', 'api_key', 'apikey', 'api-key', 'token', 'access_token', 'auth', 'authorization', 'statpad_api_key']);

/**
 * Builds the remote entry: the tools of createStatpadMcpServer over Streamable HTTP, statelessly,
 * one server per request. Each request must carry the caller's own Statpad API key as
 * `Authorization: Bearer <key>`. The key is sent only to the Statpad API, so every tool call
 * counts against the caller's plan, and a request without a key gets no data.
 */
export function createStatpadHttpHandler(options: StatpadHttpOptions = {}): StatpadHttpHandler {
  const log = options.logger ?? silentLogger;
  const mcp = createMcpHandler(
    ({ authInfo }) =>
      createStatpadMcpServer({
        apiKey: authInfo?.token ?? '',
        baseUrl: options.baseUrl,
        fetch: options.fetch,
        now: options.now,
        logger: log,
        transport: 'http',
        timeoutMs: options.timeoutMs,
      }),
    { onerror: (error) => log('warn', 'transport error', { error: error.name }) },
  );

  return async (request) => {
    if (hasCredentialInQuery(new URL(request.url))) {
      return json(400, {
        error: 'invalid_request',
        error_description:
          "Don't put a Statpad API key in the URL. Remove it from the query string, send it as Authorization: Bearer <key>, and revoke the key on the Keys page at https://app.statpad.dev, because URLs are logged.",
      });
    }
    const key = bearerToken(request.headers.get('Authorization'));
    if (key === undefined) {
      return unauthorized(
        'invalid_request',
        'This MCP server needs a Statpad API key. Send it as Authorization: Bearer <key>. Create a key on the Keys page at https://app.statpad.dev.',
      );
    }
    if (!isWellFormedApiKey(key)) {
      return unauthorized(
        'invalid_token',
        "The bearer token isn't a Statpad API key. A key starts with sporty_ and is 67 characters long. Copy the whole key from the Keys page at https://app.statpad.dev.",
      );
    }
    return mcp.fetch(request, { authInfo: { token: key, clientId: 'statpad-api-key', scopes: [] } });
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

function unauthorized(error: 'invalid_request' | 'invalid_token', description: string): Response {
  return json(401, { error, error_description: description }, {
    'WWW-Authenticate': error === 'invalid_token' ? `Bearer realm="statpad", error="invalid_token"` : 'Bearer realm="statpad"',
  });
}

function json(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}
