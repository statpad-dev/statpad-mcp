import type { Injury } from '@statpad/sdk';
import * as z from 'zod/v4';

import { REQUEST_BUDGET } from '../context.js';
import { INJURY_LEAGUES, leagueLabel } from '../coverage.js';
import { clip, dropNulls, MAX_TOKENS, TARGET_TOKENS } from '../output.js';
import { fold } from '../text.js';
import { defineTool, leagueArg, outputSchema, teamRefSchema } from './common.js';
import { nextOffset, notes, offsetArg, pageRows, resolveTeam, teamArg, teamIndex } from './lookup.js';

const PAGE = 500;

const row = z.object({
  player: z.string(),
  position: z.string().optional(),
  team: z.string().optional(),
  status: z.string().optional(),
  injury: z.string().optional(),
  practice: z.string().optional(),
  comment: z.string().optional(),
  estimated_return: z.string().optional(),
  reported_at: z.string().optional(),
});

export const getInjuries = defineTool({
  name: 'get_injuries',
  title: 'Get injuries',
  description: `List the open injuries of a league, a team or a player, with status, injury and expected return where known. Statpad has them for ${INJURY_LEAGUES.join(', ')}. ncaaf and ncaab come from the availability reports teams publish before games, which don't name the injury and don't cover every team.`,
  input: z.object({
    league: leagueArg,
    team: teamArg.describe('Only this team: name, abbreviation or id.'),
    player: z.string().min(1).max(100).optional().describe('Only players whose name contains this.'),
    status: z
      .string()
      .regex(/^[a-z0-9_]+$/)
      .optional()
      .describe('Only this status, such as out, questionable, doubtful, day_to_day or injured_reserve.'),
    offset: offsetArg,
  }),
  output: outputSchema({
    league: z.string(),
    team: teamRefSchema.partial({ alias: true, name: true }).optional(),
    count: z.number().describe('How many injuries matched, before paging.'),
    by_status: z.record(z.string(), z.number()).optional(),
    injuries: z.array(row),
    next_offset: nextOffset,
  }),
  async run({ league, team: wanted, player, status, offset }, ctx) {
    const team = wanted === undefined ? undefined : await resolveTeam(ctx, league, wanted);
    const read = (cursor?: string) =>
      ctx
        .request((signal) =>
          ctx.statpad.leagueNews.listInjuries({
            path: { league },
            query: { limit: PAGE, ...(team ? { team_id: team.id } : {}), ...(cursor ? { cursor } : {}) },
            signal,
          }),
        )
        .then((response) => response.data);
    const [first, teams] = await Promise.all([read(), team ? undefined : teamIndex(ctx, league)]);
    const pages = [first];
    while (pages.at(-1)!.next_cursor !== null && ctx.requests < REQUEST_BUDGET) pages.push(await read(pages.at(-1)!.next_cursor!));
    const cut = pages.at(-1)!.next_cursor !== null;

    const players = new Map(pages.flatMap((page) => page.players).map((entry) => [entry.id, entry]));
    const all = pages.flatMap((page) => page.data);
    const matched = all.filter(
      (injury) =>
        (status === undefined || injury.status === status) &&
        (player === undefined || fold(players.get(injury.player_id)?.full_name ?? '').includes(fold(player))),
    );
    const rows = matched.map((injury) => ({
      player: players.get(injury.player_id)?.full_name ?? injury.player_id,
      position: players.get(injury.player_id)?.primary_position ?? undefined,
      team: team || !injury.team_id ? undefined : (teams?.name(injury.team_id) ?? injury.team_id),
      status: injury.status ?? undefined,
      injury: describeInjury(injury),
      practice: injury.practice_status ?? undefined,
      comment: injury.comment ? clip(injury.comment) : undefined,
      estimated_return: injury.estimated_return ?? undefined,
      reported_at: injury.reported_at?.slice(0, 10),
    }));
    const result = pageRows(rows, { offset, tokens: team || player ? MAX_TOKENS : TARGET_TOKENS, narrow: 'pass team or status' }, (injuries) =>
      dropNulls({ league, team, count: rows.length, by_status: rows.length > 1 ? tally(matched) : undefined, injuries }),
    );
    const college = league === 'ncaaf' || league === 'ncaab';
    const note = notes(
      result.note,
      rows.length === 0 && emptyNote(league, all.length > 0, { team: team?.name ?? wanted, player, status }),
      INJURY_LEAGUES.includes(league) && college && 'Not every team publishes an availability report, so a team or player missing here may still have injuries.',
      cut && `The league has more injuries than one call can read, so this covers the first ${all.length}. Pass team for a complete list.`,
    );
    return { ...result, ...(cut ? { truncated: true } : {}), ...(note ? { note } : {}) };
  },
});

function describeInjury({ side, body_part, detail }: Injury): string | undefined {
  return [side, body_part, detail].filter(Boolean).join(' ') || undefined;
}

function tally(injuries: Injury[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { status } of injuries) counts[status ?? 'unknown'] = (counts[status ?? 'unknown'] ?? 0) + 1;
  return counts;
}

function emptyNote(league: string, others: boolean, filters: { team?: string | undefined; player?: string | undefined; status?: string | undefined }): string {
  const label = leagueLabel(league);
  if (!INJURY_LEAGUES.includes(league)) return `Statpad has no ${label} injury reports, so this doesn't mean nobody is hurt.`;
  if (others && (filters.player || filters.status)) return `No open injury matches${filters.player ? ` "${filters.player}"` : ''}${filters.status ? ` with status ${filters.status}` : ''}.`;
  const between = league === 'mls' || league === 'nwsl' ? ' Between seasons the list is empty.' : '';
  return `Statpad lists no open injuries for ${filters.team ?? label} right now.${between}`;
}
