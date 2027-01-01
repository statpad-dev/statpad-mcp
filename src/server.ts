import { McpServer } from '@modelcontextprotocol/server';

import { CallContext } from './context.js';
import { INJURY_LEAGUES, TRANSACTION_LEAGUES } from './coverage.js';
import { describeError } from './errors.js';
import { type Logger, silentLogger } from './log.js';
import { dropNulls, estimateTokens } from './output.js';
import type { Tool } from './tools/common.js';
import { TOOLS } from './tools/index.js';
import { VERSION } from './version.js';

export interface StatpadMcpOptions {
  /** A Statpad API key. It is sent only to the API, never logged or returned. */
  apiKey: string;
  /** @default 'https://api.statpad.dev' */
  baseUrl?: string | undefined;
  /** The fetch the Statpad client uses, for tests and proxies. */
  fetch?: typeof fetch | undefined;
  /** The clock that resolves today, yesterday and tomorrow. */
  now?: () => Date;
  logger?: Logger;
  /** Names the entry point in the User-Agent header, such as stdio. */
  transport?: string;
  /** How long one tool call may take. @default 10000 */
  timeoutMs?: number;
}

export const INSTRUCTIONS = `Statpad is a live sports data API. These tools read its schedules, live game state, play-by-play, drives, at-bats, box scores, standings, rosters, depth charts, injuries, transactions, players and season stats. Every tool is read-only.

Coverage. Call list_leagues for the leagues this key can read. That list is the only source of truth for coverage, so don't assume a league exists because it is well known. How far back a league's games go varies: some start with the first game of their latest season, others with November 2026, and the WNBA may have none until its 2027 season. Until its 2027 season starts, MLB's only finished games are a few from 2026. find_games shows what is there, so check it before you say a past game isn't available. Otherwise there are no earlier seasons. Season stats and leaders, in the leagues that have them, cover the season from its start. MLB's and the WNBA's start with their 2027 seasons. In the Champions League and Europa League they cover only the league phase. season is the year a season starts, so 2026-27 is 2026.

Not every league has every kind of data. Standings: get_standings takes any league and says so when it has none yet. Injuries: ${INJURY_LEAGUES.join(', ')}. Transactions: ${TRANSACTION_LEAGUES.join(', ')}. When a result's note says Statpad doesn't have something, tell the user that plainly instead of guessing or using memory. An empty result with such a note doesn't mean nothing happened.

Not available in any league: betting odds, predictions, polls and rankings, contracts and awards, and a player's game log as one list. If you add up player lines for a team total, say that you did. MLB box score player lines have doubles, triples and stolen bases, and wins, losses, saves, holds and blown_saves after the final. A stat missing from a line isn't zero: Statpad doesn't know it, and the team total doesn't say whose it was. sac_hits are sacrifice bunts, which hits doesn't count. A team's left_on_base adds up each hitter's own count, so it isn't the Team LOB on a scoreboard. If doubles or triples are missing, count them from the at-bats' result in get_plays mode drives with limit 150 and say that you did. If that result is truncated, or its count is higher than the at-bats it returned, say your count covers only those. Pitch counts are missing from the lines in some MLB games, such as some spring training games.

Workflow. find_games returns game ids, and find_teams returns team ids. With a game id, get_game gives the score and live situation, get_plays the recent or scoring plays and the drives or at-bats, get_box_score the score by period, team totals and player stats, and get_roster who dressed. get_player does player search by name and gives season stats, and get_leaders ranks players by a season stat. Every team argument takes a name, so call find_teams only when a name is ambiguous or a tool asks for an id.

Dates and times. find_games reads date as a schedule day in tz, which defaults to America/New_York, and resolves today, yesterday and tomorrow in that zone. Timestamps in results are UTC unless the field is local_time. Statpad lists every game the league has published with both teams known, through the end of its season. A game whose teams aren't known yet, such as a playoff game, isn't listed until they are.

Freshness. The data is live and changes during a game, and stats can be corrected after the final whistle. When you report a live situation, give live_state.updated_at as its time. To follow a game, pass the seq of a result to get_plays as after_seq.

Limits. Each tool call makes at most 3 requests to Statpad, not counting retries. Every key on the account shares one request rate and one monthly allowance, including the account's production apps, so don't poll in a tight loop. If a result has a warning field, pass it on to the user.`;

/**
 * Builds an MCP server with the Statpad tools. It knows nothing about its transport, so the
 * stdio entry and the HTTP entry in http.ts share it as their factory.
 */
export function createStatpadMcpServer(options: StatpadMcpOptions): McpServer {
  const server = new McpServer({ name: 'statpad', title: 'Statpad', version: VERSION }, { instructions: INSTRUCTIONS });
  for (const tool of TOOLS) registerTool(server, tool, options);
  return server;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function registerTool(server: McpServer, tool: Tool<any, any>, options: StatpadMcpOptions): void {
  const log = options.logger ?? silentLogger;
  const config = {
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    userAgent: `statpad-mcp/${VERSION} (${options.transport ?? 'stdio'})`,
    logger: log,
  };
  const redact = (text: string) => (options.apiKey ? text.split(options.apiKey).join('[redacted]') : text);

  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      outputSchema: tool.output,
      annotations: { title: tool.title, readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args: Record<string, unknown>, extra: { mcpReq: { signal: AbortSignal } }) => {
      const started = Date.now();
      const ctx = new CallContext(config, {
        now: options.now ?? (() => new Date()),
        signal: extra.mcpReq.signal,
        timeoutMs: options.timeoutMs,
      });
      try {
        const output = await tool.run(args, ctx);
        const warning = ctx.lowAllowanceWarning();
        const text = redact(JSON.stringify(dropNulls(warning ? { ...output, warning } : output)));
        log('info', 'tool call', { tool: tool.name, requests: ctx.requests, ms: Date.now() - started, tokens: estimateTokens(text) });
        return { content: [{ type: 'text' as const, text }], structuredContent: JSON.parse(text) as Record<string, unknown> };
      } catch (error) {
        const body = describeError(error, ctx, typeof args.league === 'string' ? args.league : undefined, options.transport);
        const text = redact(JSON.stringify(dropNulls(body)));
        log('warn', 'tool error', { tool: tool.name, requests: ctx.requests, ms: Date.now() - started, error: body.error, request_id: body.request_id });
        return { content: [{ type: 'text' as const, text }], isError: true };
      }
    },
  );
}
