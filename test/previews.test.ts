import { describe, expect, it } from 'vitest';

import { connect } from './helpers/harness.js';
import { TEST_KEY } from './helpers/stub.js';

const tool = {
  name: 'test_preview',
  description: 'Read a test result',
  path: '/v1/test-preview',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

describe('customer tool discovery', () => {
  for (const era of ['modern', 'legacy'] as const) {
    it(`checks the current grant when listing and calling on ${era}`, async () => {
      let enabled = true;
      const h = await connect({
        era,
        override(url) {
          if (url.pathname === '/v1/mcp-tools' && enabled) return Response.json({ tools: [tool] });
          if (url.pathname === tool.path) return Response.json({ ok: true });
          return new Response(null, { status: 404 });
        },
      });
      try {
        const { tools } = await h.client.listTools();
        expect(tools.at(-1)).toMatchObject({ name: tool.name, inputSchema: tool.inputSchema });
        expect(tools.at(-1)).not.toHaveProperty('path');
        expect((await h.call(tool.name)).json).toEqual({ ok: true });
        enabled = false;
        await expect(h.client.callTool({ name: tool.name, arguments: {} })).rejects.toThrow(/not found/);
        expect((await h.client.listTools()).tools).toHaveLength(6);
        expect(h.stub.requests.filter((r) => new URL(r.url).pathname === tool.path)).toHaveLength(1);
        for (const request of h.stub.requests) {
          expect(request.headers.get('Authorization')).toBe(`Bearer ${TEST_KEY}`);
          expect(request.redirect).toBe('error');
        }
      } finally {
        await h.close();
      }
    });
  }

  it.each([{ path: '//other.invalid' }, { name: 'list_leagues' }, { path: '/v1/../admin' }, { description: TEST_KEY }])(
    'uses only public tools for an invalid catalog %#: no follow-up request',
    async (invalid) => {
      const h = await connect({ override: () => Response.json({ tools: [{ ...tool, ...invalid }] }) });
      try {
        expect((await h.client.listTools()).tools).toHaveLength(6);
        await expect(h.client.callTool({ name: tool.name, arguments: {} })).rejects.toThrow(/not found/);
        expect(h.stub.requests.every((r) => new URL(r.url).pathname === '/v1/mcp-tools')).toBe(true);
      } finally {
        await h.close();
      }
    },
  );
});
