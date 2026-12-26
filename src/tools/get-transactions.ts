import * as z from 'zod/v4';

import { ToolInputError } from '../context.js';
import { ANNOUNCED_TRANSACTION_LEAGUES, DERIVED_TRANSACTION_LEAGUES, leagueLabel, TRANSACTION_LEAGUES } from '../coverage.js';
import { dropNulls, fitCount, TARGET_TOKENS } from '../output.js';
import { fold } from '../text.js';
import { DEFAULT_TIME_ZONE, localParts } from '../time.js';
import { defineTool, leagueArg, outputSchema, teamRefSchema } from './common.js';
import { cursorArg, nextCursor, notes, resolveTeam, teamArg, teamIndex } from './lookup.js';

const PAGE = 500;
/** API pages a call reads. A fixed number, so a cursor finds the same rows on the next call. The team list takes the third request. */
const PART_PAGES = 2;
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
  description: `List a league's roster moves, newest first: signings, releases, trades and call-ups in ${ANNOUNCED_TRANSACTION_LEAGUES.join(', ')}; and players joining or leaving a club, as Statpad's rosters show them, in ${DERIVED_TRANSACTION_LEAGUES.join(', ')}. since sets how far back to read, ${DEFAULT_DAYS} days by default. A call that can't read up to today returns the oldest part and a next_cursor.`,
  input: z.object({
    league: leagueArg,
    since: z
      .union([z.iso.date(), z.iso.datetime({ offset: true })])
      .optional()
      .describe(`YYYY-MM-DD or an ISO 8601 datetime. Default ${DEFAULT_DAYS} days ago.`),
    team: teamArg.describe('Only moves to or from this team: name, abbreviation or id.'),
    player: z.string().min(1).max(100).optional().describe('Only moves that name this player.'),
    cursor: cursorArg,
  }),
  output: outputSchema({
    league: z.string(),
    since: z.string(),
    team: teamRefSchema.partial({ alias: true, name: true }).optional(),
    count: z.number().describe('How many moves matched in the part read, before paging.'),
    transactions: z.array(row),
    next_cursor: nextCursor,
  }),
  async run({ league, since: wantedSince, team: wanted, player, cursor }, ctx) {
    const since = wantedSince ?? localParts(new Date(ctx.now().getTime() - DEFAULT_DAYS * 86_400_000), DEFAULT_TIME_ZONE).date;
    const from = since.includes('T') ? since : `${since}T00:00:00Z`;
    const { at, before } = cursor === undefined ? { at: undefined, before: Infinity } : parsePosition(cursor);
    const read = (page?: string) =>
      ctx
        .request((signal) =>
          ctx.statpad.leagueNews.listTransactions({ path: { league }, query: { since: from, limit: PAGE, ...(page ? { cursor: page } : {}) }, signal }),
        )
        .then((response) => response.data);
    const team = wanted === undefined ? undefined : await resolveTeam(ctx, league, wanted, PART_PAGES);
    const [first, teams] = await Promise.all([read(at), teamIndex(ctx, league)]);
    const pages = [first];
    while (pages.length < PART_PAGES && pages.at(-1)!.next_cursor !== null) pages.push(await read(pages.at(-1)!.next_cursor!));
    const newer = pages.at(-1)!.next_cursor;

    const names = new Map(pages.flatMap((page) => page.players).map((entry) => [entry.id, entry.full_name]));
    const all = pages.flatMap((page) => page.data);
    const matches = all
      .map((move, index) => ({ move, index, name: move.player_id ? names.get(move.player_id) : undefined }))
      .filter(
        ({ move, name }) =>
          (team === undefined || move.from_team_id === team.id || move.to_team_id === team.id) &&
          (player === undefined || fold(`${name ?? ''} ${move.description}`).includes(fold(player))),
      )
      .reverse();
    const left = matches.filter(({ index }) => index < before);
    const rows = left.map(({ move, name }) => ({
      date: move.effective_on,
      type: move.type,
      description: move.description,
      player: name && !fold(move.description).includes(fold(name)) ? name : undefined,
      from: teams.name(move.from_team_id) ?? move.from_team_id ?? undefined,
      to: teams.name(move.to_team_id) ?? move.to_team_id ?? undefined,
    }));
    const build = (count: number) => dropNulls({ league, since, team, count: matches.length, transactions: rows.slice(0, count) });
    const kept = fitCount(rows.length, TARGET_TOKENS, build);
    const next_cursor = kept < rows.length ? `${left[kept - 1]!.index}.${at ?? ''}` : newer === null ? undefined : `.${newer}`;
    const part = at !== undefined || newer !== null;
    const [oldest, newest] = [all[0], all.at(-1)].map((move) => move?.announced_at.slice(0, 10));
    const shown = matches.length - left.length;
    return {
      ...build(kept),
      ...(next_cursor ? { truncated: true, next_cursor } : {}),
      hint: kept < rows.length ? `Showing ${shown + 1} to ${shown + kept} of ${matches.length}. Pass next_cursor as cursor for more, or pass team.` : undefined,
      note: notes(
        matches.length === 0 && (part ? 'No move in this part matches.' : emptyNote(league, since, wanted !== undefined || player !== undefined, all.length > 0)),
        part && oldest && `This part covers ${oldest} to ${newest}, because one call reads ${PART_PAGES * PAGE} moves, from the oldest.${newer === null ? '' : ` For newer moves, read on with next_cursor, or pass a later since.`}`,
      ),
    };
  },
});

/** The part of the list that starts at API cursor `at`, and the index in it that the next rows come before. */
function parsePosition(cursor: string): { at: string | undefined; before: number } {
  const [, before, at] = /^(\d{0,4})\.(.*)$/.exec(cursor) ?? [];
  if (at === undefined) throw new ToolInputError('That cursor is not from get_transactions. Pass next_cursor from its previous result, with the same other arguments.');
  return { at: at || undefined, before: before ? Number(before) : Infinity };
}

function emptyNote(league: string, since: string, filtered: boolean, others: boolean): string {
  const label = leagueLabel(league);
  if (!TRANSACTION_LEAGUES.includes(league)) {
    const cup = league === 'ucl' || league === 'uel' ? " A club's moves are under its domestic league." : '';
    return `Statpad doesn't have ${label} transactions.${cup}`;
  }
  return filtered && others ? `No ${label} move since ${since} matches. Pass an earlier since to look further back.` : `Statpad has no ${label} moves since ${since}. Pass an earlier since to look further back.`;
}
