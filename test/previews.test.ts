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

  it.each([{ path: '//other.invalid' }, { name: 'list_leagues' }, { path: '/v1/../admin' }])(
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

  it.each([401, 429, 503])('distinguishes HTTP %i from a missing grant', async (status) => {
    let listing = false;
    const h = await connect({
      override: (url) => listing && url.pathname === '/v1/mcp-tools' ? Response.json({ tools: [tool] }) : new Response(null, { status }),
    });
    try {
      expect((await h.client.listTools()).tools).toHaveLength(6);
      for (listing of [false, true]) {
        const result = await h.call(tool.name);
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(status === 401 ? /credentials/ : status === 429 ? /limit/ : /temporarily/);
      }
    } finally {
      await h.close();
    }
  });

  it('ignores unsupported siblings and rejects decoded credentials in listings and results', async () => {
    const escaped = TEST_KEY.replace(/^s/, '\\u0073');
    let listing = false;
    const h = await connect({
      override(url) {
        if (url.pathname !== '/v1/mcp-tools') return new Response(`{"data":"${escaped}"}`);
        if (!listing) return new Response(JSON.stringify({ tools: [tool] }).replace(tool.description, escaped));
        return Response.json({ tools: [{ ...tool, inputSchema: {} }, tool] });
      },
    });
    try {
      expect((await h.client.listTools()).tools).toHaveLength(6);
      listing = true;
      expect((await h.client.listTools()).tools.at(-1)?.name).toBe(tool.name);
      const result = await h.call(tool.name);
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain(TEST_KEY);
    } finally {
      await h.close();
    }
  });
});
