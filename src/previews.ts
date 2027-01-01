import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import { anySignal } from './context.js';
import type { StatpadMcpOptions } from './server.js';
import { TOOLS } from './tools/index.js';
import { VERSION } from './version.js';

const preview = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  description: z.string().min(1).max(2048),
  path: z.string().regex(/^\/v1\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/),
  inputSchema: z.strictObject({ type: z.literal('object'), properties: z.strictObject({}), additionalProperties: z.literal(false) }),
});
const catalog = z.object({ tools: z.array(z.unknown()).max(64) });

class ApiFailure extends Error {}

async function read(options: StatpadMcpOptions, path: string, signal: AbortSignal): Promise<unknown> {
  const response = await (options.fetch ?? fetch)(new URL(path, options.baseUrl ?? 'https://api.statpad.dev'), {
    headers: { Authorization: `Bearer ${options.apiKey}`, 'User-Agent': `statpad-mcp/${VERSION} (${options.transport ?? 'stdio'})` },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return;
    if (response.status === 401 || response.status === 403) throw new ApiFailure('Check your Statpad credentials and access.');
    if (response.status === 429) throw new ApiFailure('Statpad request limit reached. Check your allowance before retrying.');
    throw new ApiFailure('Statpad is temporarily unavailable. Try again later.');
  }
  const value: unknown = await response.json();
  if (JSON.stringify(value).includes(options.apiKey)) throw new ApiFailure('Invalid Statpad response.');
  return value;
}

async function load(options: StatpadMcpOptions, signal: AbortSignal) {
  const value = await read(options, '/v1/mcp-tools', signal);
  if (value === undefined) return [];
  const seen = new Set(TOOLS.map((tool) => tool.name));
  return catalog.parse(value).tools.flatMap((entry) => {
    const parsed = preview.safeParse(entry);
    if (!parsed.success || seen.has(parsed.data.name)) return [];
    seen.add(parsed.data.name);
    return [parsed.data];
  });
}

export async function discover(options: StatpadMcpOptions, signal: AbortSignal) {
  try {
    return await load(options, signal);
  } catch {
    return [];
  }
}

export function deadline(options: StatpadMcpOptions, signal: AbortSignal) {
  return anySignal([signal, AbortSignal.timeout(options.timeoutMs ?? 10_000)]);
}

export async function callPreview(options: StatpadMcpOptions, name: string, args: Record<string, unknown>, signal: AbortSignal) {
  try {
    const tool = (await load(options, signal)).find((item) => item.name === name);
    if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
    if (Object.keys(args).length) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'This tool takes no arguments');
    const result = await read(options, tool.path, signal);
    if (result !== undefined) return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    const text = error instanceof ApiFailure ? error.message : 'Tool temporarily unavailable. Try again later.';
    return { content: [{ type: 'text' as const, text }], isError: true };
  }
  throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
}
