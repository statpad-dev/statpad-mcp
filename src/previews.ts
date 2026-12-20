import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { StatpadMcpOptions } from './server.js';
import { TOOLS } from './tools/index.js';
import { VERSION } from './version.js';

const preview = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  description: z.string().min(1).max(2048),
  path: z.string().regex(/^\/v1\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/),
  inputSchema: z.strictObject({ type: z.literal('object'), properties: z.strictObject({}), additionalProperties: z.literal(false) }),
});
const catalog = z.object({ tools: z.array(preview).max(64) });

async function read(options: StatpadMcpOptions, path: string, signal: AbortSignal): Promise<unknown> {
  const response = await (options.fetch ?? fetch)(new URL(path, options.baseUrl ?? 'https://api.statpad.dev'), {
    headers: { Authorization: `Bearer ${options.apiKey}`, 'User-Agent': `statpad-mcp/${VERSION} (${options.transport ?? 'stdio'})` },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  const text = await response.text();
  if (!text.includes(options.apiKey)) return JSON.parse(text);
}

export async function discover(options: StatpadMcpOptions, signal: AbortSignal) {
  try {
    const { tools } = catalog.parse(await read(options, '/v1/mcp-tools', signal));
    const seen = new Set(TOOLS.map((tool) => tool.name));
    for (const tool of tools) {
      if (seen.has(tool.name)) return [];
      seen.add(tool.name);
    }
    return tools;
  } catch {
    return [];
  }
}

export function deadline(options: StatpadMcpOptions, signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 10_000)]);
}

export async function callPreview(options: StatpadMcpOptions, name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const tool = (await discover(options, signal)).find((item) => item.name === name);
  if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
  if (Object.keys(args).length) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'This tool takes no arguments');
  try {
    const result = await read(options, tool.path, signal);
    if (result !== undefined) return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
  } catch {
    return { content: [{ type: 'text' as const, text: 'Tool temporarily unavailable' }], isError: true };
  }
  throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
}
