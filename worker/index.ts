import { createStatpadHttpHandler, type StatpadHttpHandler } from '../src/http.js';
import type { Logger } from '../src/log.js';

interface Env {
  /** Overrides https://api.statpad.dev, such as for a staging API. */
  STATPAD_BASE_URL?: string;
}

const DOCS = 'https://statpad.dev/docs/mcp';

/** One JSON line per event, which Workers Logs indexes. Nothing logged here carries a key. */
const logger: Logger = (level, message, fields) => {
  if (level === 'debug') return;
  console.log(JSON.stringify({ level, message, ...fields }));
};

let handler: StatpadHttpHandler | undefined;

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/mcp') {
      handler ??= createStatpadHttpHandler({ baseUrl: env.STATPAD_BASE_URL || undefined, logger });
      return handler(request);
    }
    if (pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) return Response.redirect(DOCS, 302);
    return new Response(`Not found. The Statpad MCP endpoint is https://mcp.statpad.dev/mcp, and its docs are at ${DOCS}.\n`, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },
} satisfies ExportedHandler<Env>;
