import * as z from 'zod/v4';

import { REQUEST_BUDGET } from '../context.js';
import { ANNOUNCED_TRANSACTION_LEAGUES, DERIVED_TRANSACTION_LEAGUES, leagueLabel, TRANSACTION_LEAGUES } from '../coverage.js';
import { dropNulls, TARGET_TOKENS } from '../output.js';
import { fold } from '../text.js';
import { DEFAULT_TIME_ZONE, localParts } from '../time.js';
import { defineTool, leagueArg, outputSchema, teamRefSchema } from './common.js';
import { nextOffset, notes, offsetArg, pageRows, resolveTeam, teamArg, teamIndex } from './lookup.js';

const PAGE = 500;
const DEFAULT_DAYS = 7;

const row = z.object({
  date: z.string(),
  type: z.string(),
  description: z.string(),
  player: z.string().optional().describe("Set when the description doesn't name the player."),
  from: z.string().optional(),
  to: z.string().optional(),
});

export const getTransactions = defineTool({
  name: 'get_transactions',
  title: 'Get transactions',
  description: `List a league's roster moves, newest first: signings, releases, trades and call-ups in ${ANNOUNCED_TRANSACTION_LEAGUES.join(', ')}; and players joining or leaving a club, as Statpad's rosters show them, in ${DERIVED_TRANSACTION_LEAGUES.join(', ')}. since sets how far back to read, ${DEFAULT_DAYS} days by default.`,
  input: z.object({
    league: leagueArg,
    since: z
      .union([z.iso.date(), z.iso.datetime({ offset: true })])
      .optional()
      .describe(`YYYY-MM-DD or an ISO 8601 datetime. Default ${DEFAULT_DAYS} days ago.`),
    team: teamArg.describe('Only moves to or from this team: name, abbreviation or id.'),
    player: z.string().min(1).max(100).optional().describe('Only moves that name this player.'),
    offset: offsetArg,
  }),
  output: outputSchema({
    league: z.string(),
    since: z.string(),
    team: teamRefSchema.partial({ alias: true, name: true }).optional(),
    count: z.number().describe('How many moves matched, before paging.'),
    transactions: z.array(row),
    next_offset: nextOffset,
  }),
  async run({ league, since: wantedSince, team: wanted, player, offset }, ctx) {
    const since = wantedSince ?? localParts(new Date(ctx.now().getTime() - DEFAULT_DAYS * 86_400_000), DEFAULT_TIME_ZONE).date;
    const from = since.includes('T') ? since : `${since}T00:00:00Z`;
    const read = (cursor?: string) =>
      ctx
        .request((signal) =>
          ctx.statpad.leagueNews.listTransactions({ path: { league }, query: { since: from, limit: PAGE, ...(cursor ? { cursor } : {}) }, signal }),
        )
        .then((response) => response.data);
    const team = wanted === undefined ? undefined : await resolveTeam(ctx, league, wanted);
    const [first, teams] = await Promise.all([read(), teamIndex(ctx, league)]);
    const pages = [first];
    while (pages.at(-1)!.next_cursor !== null && ctx.requests < REQUEST_BUDGET) pages.push(await read(pages.at(-1)!.next_cursor!));
    const cut = pages.at(-1)!.next_cursor !== null;

    const names = new Map(pages.flatMap((page) => page.players).map((entry) => [entry.id, entry.full_name]));
    const all = pages.flatMap((page) => page.data);
    const rows = all
      .map((move) => ({ move, name: move.player_id ? names.get(move.player_id) : undefined }))
      .filter(
        ({ move, name }) =>
          (team === undefined || move.from_team_id === team.id || move.to_team_id === team.id) &&
          (player === undefined || fold(`${name ?? ''} ${move.description}`).includes(fold(player))),
      )
      .reverse()
      .map(({ move, name }) => ({
        date: move.effective_on,
        type: move.type,
        description: move.description,
        player: name && !fold(move.description).includes(fold(name)) ? name : undefined,
        from: teams.name(move.from_team_id) ?? move.from_team_id ?? undefined,
        to: teams.name(move.to_team_id) ?? move.to_team_id ?? undefined,
      }));
    const result = pageRows(rows, { offset, tokens: TARGET_TOKENS, narrow: 'pass team' }, (transactions) =>
      dropNulls({ league, since, team, count: rows.length, transactions }),
    );
    const last = all.at(-1)?.announced_at.slice(0, 10);
    const note = notes(
      result.note,
      rows.length === 0 && emptyNote(league, since, wanted !== undefined || player !== undefined, all.length > 0),
      cut && `One call reads the first ${all.length} moves from since, so this stops at ${last}. Pass since ${last} for later ones.`,
    );
    return { ...result, ...(cut ? { truncated: true } : {}), ...(note ? { note } : {}) };
  },
});

function emptyNote(league: string, since: string, filtered: boolean, others: boolean): string {
  const label = leagueLabel(league);
  if (!TRANSACTION_LEAGUES.includes(league)) {
    const cup = league === 'ucl' || league === 'uel' ? " A club's moves are under its domestic league." : '';
    return `Statpad doesn't have ${label} transactions.${cup}`;
  }
  return filtered && others ? `No ${label} move since ${since} matches. Pass an earlier since to look further back.` : `Statpad has no ${label} moves since ${since}. Pass an earlier since to look further back.`;
}
