import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { createStatpadHttpHandler } from '../src/http.js';
import type { Logger } from '../src/log.js';
import { createStub, problem, type StubOptions, TEST_KEY } from './helpers/stub.js';

const ENDPOINT = 'https://mcp.test/mcp';
const UNKNOWN_KEY = 'sporty_ZZZZZZZZZZZZZZZZ.QRSTUVWXYZabcdefghijklmnopqrstuvwxyz012345w';

function serve(override?: StubOptions['override']) {
  const stub = createStub({ override });
  const logs: string[] = [];
  const logger: Logger = (level, message, fields) => logs.push(JSON.stringify({ level, message, ...fields }));
  const handler = createStatpadHttpHandler({ fetch: stub.fetch, logger, now: () => new Date('2026-11-12T17:00:00Z') });
  return { stub, logs, handler };
}

async function connect(handler: (request: Request) => Promise<Response>, key: string, era: 'modern' | 'legacy') {
  const client = new Client({ name: 'statpad-mcp-http-tests', version: '1.0.0' }, era === 'modern' ? { versionNegotiation: { mode: 'auto' } } : {});
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
      fetch: (url, init) => handler(new Request(url, init)),
    }),
  );
  return client;
}

function initialize(headers: Record<string, string>, url = ENDPOINT): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '1' } },
    }),
  });
}

describe('remote entry over Streamable HTTP', () => {
  for (const era of ['modern', 'legacy'] as const) {
    it(`serves the tools to a ${era} client with the caller's key`, async () => {
      const { stub, logs, handler } = serve();
      const client = await connect(handler, TEST_KEY, era);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'find_games',
        'find_teams',
        'get_box_score',
        'get_game',
        'get_injuries',
        'get_leaders',
        'get_player',
        'get_plays',
        'get_roster',
        'get_standings',
        'get_transactions',
        'list_leagues',
      ]);

      const result = await client.callTool({ name: 'list_leagues', arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(stub.requests.map((request) => new URL(request.url).pathname)).toEqual(['/v1/mcp-tools', '/v1/leagues']);
      for (const request of stub.requests) {
        expect(request.headers.get('Authorization')).toBe(`Bearer ${TEST_KEY}`);
        expect(request.headers.get('User-Agent')).toMatch(/^statpad-mcp\/\S+ \(http\)/);
      }
      expect(logs.join('\n')).not.toContain(TEST_KEY);
      await client.close();
    });
  }

  it('maps a key Statpad rejects to an unauthorized tool error about the Authorization header', async () => {
    const { logs, handler } = serve(() => problem(401, 'unauthorized', 'The API key is missing, unknown or revoked.'));
    const client = await connect(handler, UNKNOWN_KEY, 'modern');
    const result = await client.callTool({ name: 'list_leagues', arguments: {} });
    const text = (result.content as { text: string }[])[0]!.text;
    expect(result.isError).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ error: 'unauthorized' });
    expect(text).toContain('Authorization: Bearer');
    expect(text).not.toContain('STATPAD_API_KEY');
    expect(text).not.toContain(UNKNOWN_KEY);
    expect(logs.join('\n')).not.toContain(UNKNOWN_KEY);
    await client.close();
  });

  const refusals: { name: string; request: Request; status: number; error: string; challenge?: RegExp }[] = [
    { name: 'no Authorization header', request: initialize({}), status: 401, error: 'invalid_request', challenge: /^Bearer realm="statpad"$/ },
    { name: 'a Basic credential', request: initialize({ Authorization: `Basic ${btoa(`user:${TEST_KEY}`)}` }), status: 401, error: 'invalid_request', challenge: /^Bearer / },
    { name: 'a bearer token that is not a key', request: initialize({ Authorization: 'Bearer sporty_short' }), status: 401, error: 'invalid_token', challenge: /error="invalid_token"/ },
    { name: 'a key in the query string', request: initialize({}, `${ENDPOINT}?api_key=${TEST_KEY}`), status: 400, error: 'invalid_request' },
    {
      name: 'a key in the query string beside a valid header',
      request: initialize({ Authorization: `Bearer ${TEST_KEY}` }, `${ENDPOINT}?k=${TEST_KEY}`),
      status: 400,
      error: 'invalid_request',
    },
  ];
  for (const refusal of refusals) {
    it(`refuses ${refusal.name} without calling Statpad`, async () => {
      const { stub, handler } = serve();
      const response = await handler(refusal.request);
      expect(response.status).toBe(refusal.status);
      const body = (await response.json()) as { error: string; error_description: string };
      expect(body.error).toBe(refusal.error);
      expect(JSON.stringify(body)).not.toContain(TEST_KEY);
      if (refusal.challenge) expect(response.headers.get('WWW-Authenticate')).toMatch(refusal.challenge);
      expect(stub.requests).toHaveLength(0);
    });
  }

  it('serves plain HTTP unless https is required', async () => {
    const http = ENDPOINT.replace('https:', 'http:');
    const authorized = { Authorization: `Bearer ${TEST_KEY}` };
    expect((await serve().handler(initialize(authorized, http))).status).toBe(200);

    const required = createStatpadHttpHandler({ fetch: createStub().fetch, requireHttps: true });
    expect((await required(initialize(authorized))).status).toBe(200);
    for (const request of [initialize(authorized, http), initialize({}, http)]) {
      const response = await required(request);
      expect(response.status).toBe(403);
      const body = JSON.stringify(await response.json());
      expect(body).toContain('Use https:// instead.');
      expect(body).not.toContain(TEST_KEY);
    }

    const inQuery = await required(initialize({}, `${http}?api_key=${TEST_KEY}`));
    expect(inQuery.status).toBe(403);
    expect(JSON.stringify(await inQuery.json())).toMatch(/Use https:.* revoke the key/);
  });
});

describe('remote entry with a token exchange', () => {
  const METADATA = 'https://mcp.test/.well-known/oauth-protected-resource/mcp';

  function serveOAuth(override?: StubOptions['override']) {
    const stub = createStub({ override });
    const tokens: string[] = [];
    let rejections = 0;
    const handler = createStatpadHttpHandler({
      fetch: stub.fetch,
      now: () => new Date('2026-11-12T17:00:00Z'),
      resourceMetadata: METADATA,
      exchange: async (token) => {
        tokens.push(token);
        if (token !== 'oauth-token') return new Response(null, { status: 401 });
        return { apiKey: TEST_KEY, rejected: async () => void rejections++ };
      },
    });
    return { stub, tokens, handler, rejections: () => rejections };
  }

  it('calls Statpad with the exchanged key, never the access token', async () => {
    const { stub, tokens, handler } = serveOAuth();
    const client = await connect(handler, 'oauth-token', 'modern');
    const result = await client.callTool({ name: 'list_leagues', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(tokens.every((t) => t === 'oauth-token')).toBe(true);
    expect(stub.requests.map((r) => r.headers.get('Authorization'))).toEqual([`Bearer ${TEST_KEY}`]);
    expect(stub.requests[0]!.headers.get('User-Agent')).toMatch(/\(http-oauth\)/);
    await client.close();
  });

  it('reports a key Statpad rejects so the server can forget it', async () => {
    const { handler, rejections } = serveOAuth(() => problem(401, 'unauthorized', 'The API key is missing, unknown or revoked.'));
    const client = await connect(handler, 'oauth-token', 'modern');
    const result = await client.callTool({ name: 'list_leagues', arguments: {} });
    const text = (result.content as { text: string }[])[0]!.text;
    expect(result.isError).toBe(true);
    expect(text).toContain('try once more');
    expect(text).not.toContain(TEST_KEY);
    expect(rejections()).toBe(1);
    await client.close();
  });

  it('still takes a Statpad API key directly', async () => {
    const { stub, tokens, handler } = serveOAuth();
    const client = await connect(handler, TEST_KEY, 'modern');
    await client.callTool({ name: 'list_leagues', arguments: {} });
    expect(tokens).toHaveLength(0);
    expect(stub.requests[0]!.headers.get('User-Agent')).toMatch(/\(http\)/);
    await client.close();
  });

  it('names the resource metadata in its challenge', async () => {
    const { handler } = serveOAuth();
    const response = await handler(initialize({}));
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(`Bearer realm="statpad", resource_metadata="${METADATA}"`);
  });

  it("returns the exchange's refusal as is", async () => {
    const { stub, handler } = serveOAuth();
    const response = await handler(initialize({ Authorization: 'Bearer other-token' }));
    expect(response.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });
});
