import * as z from 'zod/v4';

import type { CallContext } from '../context.js';
import { leagueLabel, sportOf } from '../coverage.js';
import { dropNulls, MAX_TOKENS } from '../output.js';
import type { TeamRef } from '../teams.js';
import { fold } from '../text.js';
import { defineTool, gameIdArg, gameTeams, getGame, leagueArg, matchGameTeam, outputSchema, seqSchema, teamRefSchema } from './common.js';
import { nextOffset, notes, offsetArg, pageRows, resolveTeam, teamArg, unlessMissing } from './lookup.js';

const playerRow = z.object({
  player: z.string(),
  team: z.string().optional(),
  position: z.string().optional(),
  jersey: z.string().optional(),
  starter: z.boolean().optional(),
  status: z.string().optional().describe('Left out when active.'),
});

const input = z
  .object({
    league: leagueArg,
    team: teamArg.describe('Team name, abbreviation or id. With game_id, only this side.'),
    game_id: gameIdArg.optional().describe("A game id from find_games, for that game's roster."),
    view: z.enum(['roster', 'depth_chart']).default('roster').describe('depth_chart needs team and no game_id.'),
    date: z.iso.date().optional().describe("The team's roster as of this day, YYYY-MM-DD. Default today."),
    position: z.string().min(1).max(20).optional().describe('Only this position, such as QB.'),
    offset: offsetArg,
  })
  .superRefine((args, issues) => {
    const reject = (path: string, message: string) => issues.addIssue({ code: 'custom', path: [path], message });
    if (args.team === undefined && args.game_id === undefined) reject('team', 'Pass team, game_id or both.');
    if (args.view === 'depth_chart' && args.game_id !== undefined) reject('view', 'depth_chart takes team, not game_id.');
    if (args.date !== undefined && (args.game_id !== undefined || args.view === 'depth_chart')) reject('date', "date works only with a team's roster.");
  });

type Args = z.output<typeof input>;

const output = outputSchema({
  league: z.string(),
  team: teamRefSchema.partial({ alias: true, name: true }).optional(),
  game_id: z.string().optional(),
  status: z.string().optional().describe("The game's status."),
  away: teamRefSchema.optional(),
  home: teamRefSchema.optional(),
  date: z.string().optional(),
  count: z.number().optional().describe('How many players matched, before paging.'),
  players: z.array(playerRow).optional(),
  derived: z.boolean().optional().describe("True for a depth chart Statpad worked out from recent games, not the team's own."),
  as_of: z.string().optional(),
  depth_chart: z
    .record(z.string(), z.record(z.string(), z.array(z.string())))
    .optional()
    .describe('Unit, then position, then its players in order, starter first.'),
  next_offset: nextOffset,
  seq: seqSchema.optional(),
});

type Output = z.output<typeof output>;

export const getRoster = defineTool({
  name: 'get_roster',
  title: 'Get a roster or depth chart',
  description:
    "Get the players on a team, a team's depth chart, or who dressed for a game. With team: the current roster, or an earlier day's with date. With team and view depth_chart: each position's players in order, which in soccer is the likely lineup. With game_id: both sides' players in that game, with starters where the league marks them. Every league has team rosters.",
  input,
  output,
  async run(args, ctx) {
    if (args.game_id !== undefined) return gameRoster(args, args.game_id, ctx);
    const team = await resolveTeam(ctx, args.league, args.team!);
    return args.view === 'depth_chart' ? depthChart(args, team, ctx) : teamRoster(args, team, ctx);
  },
});

const samePosition = (wanted: string | undefined, position: string | null) => wanted === undefined || fold(position ?? '') === fold(wanted);

const activeOnly = (status: string) => (status === 'active' ? undefined : status);

async function teamRoster(args: Args, team: { id: string } & Partial<TeamRef>, ctx: CallContext): Promise<Output> {
  const { league, date, position, offset } = args;
  const { data } = await ctx.request((signal) =>
    ctx.statpad.teams.getTeamRoster({ path: { league, team_id: team.id }, query: { limit: 500, ...(date ? { date } : {}) }, signal }),
  );
  const names = new Map(data.players.map((player) => [player.id, player.full_name]));
  const rows = data.data
    .filter((entry) => samePosition(position, entry.position))
    .map((entry) => ({
      player: names.get(entry.player_id) ?? entry.player_id,
      position: entry.position ?? undefined,
      jersey: entry.jersey ?? undefined,
      status: activeOnly(entry.status),
    }));
  const result = pageRows(rows, { offset, tokens: MAX_TOKENS }, (players) => dropNulls({ league, team, date, count: rows.length, players }));
  if (data.data.length === 0) {
    return {
      ...result,
      note: date
        ? `Statpad has no roster for this team on ${date}. Its team rosters start in December 2026.`
        : 'Statpad has no roster for this team.',
    };
  }
  if (rows.length === 0) return { ...result, note: noPosition(position, data.data.map((entry) => entry.position)) };
  return result;
}

async function gameRoster(args: Args, gameId: string, ctx: CallContext): Promise<Output> {
  const { league, position, offset } = args;
  const path = { league, game_id: gameId };
  const [detail, { data }] = await Promise.all([
    getGame(ctx, league, gameId),
    ctx.request((signal) => ctx.statpad.games.listGameRoster({ path, query: { limit: 500 }, signal })),
  ]);
  const { index, away, home } = gameTeams(detail);
  const side = args.team === undefined ? undefined : matchGameTeam(args.team, away, home);
  const names = new Map(data.players.map((player) => [player.id, player.full_name]));
  const entries = data.data.filter((entry) => side === undefined || entry.team_id === side.id);
  const rows = entries
    .filter((entry) => samePosition(position, entry.position))
    .sort((a, b) => Number(b.team_id === away.id) - Number(a.team_id === away.id) || Number(b.starter) - Number(a.starter))
    .map((entry) => ({
      player: names.get(entry.player_id) ?? entry.player_id,
      team: index.alias(entry.team_id) ?? entry.team_id,
      position: entry.position ?? undefined,
      jersey: entry.jersey ?? undefined,
      starter: entry.starter || undefined,
      status: activeOnly(entry.status),
    }));
  const base = { league, game_id: gameId, status: detail.game.status, away, home, count: rows.length };
  const result = pageRows(rows, { offset, tokens: MAX_TOKENS, narrow: 'pass team for one side' }, (players) => dropNulls({ ...base, players, seq: data.seq }));
  if (entries.length === 0) {
    const waiting = ['scheduled', 'time_tbd', 'created'].includes(detail.game.status);
    return { ...result, note: waiting ? "This game's roster isn't in yet. It comes in around the start of the game." : 'Statpad has no roster for this game.' };
  }
  if (rows.length === 0) return { ...result, note: noPosition(position, entries.map((entry) => entry.position)) };
  if (!entries.some((entry) => entry.starter)) return { ...result, note: "Statpad doesn't mark the starters of this game." };
  return result;
}

async function depthChart(args: Args, team: { id: string } & Partial<TeamRef>, ctx: CallContext): Promise<Output> {
  const { league, position } = args;
  const response = await unlessMissing(ctx.request((signal) => ctx.statpad.teams.getDepthChart({ path: { league, team_id: team.id }, signal })));
  if (!response) {
    return { league, team, note: `Statpad has no ${leagueLabel(league)} depth chart for ${team.name ?? 'this team'}. Its roster may still be there, with view roster.` };
  }
  const { depth_chart: chart, players } = response.data;
  const names = new Map(players.map((player) => [player.id, player.full_name]));
  const units: Record<string, Record<string, string[]>> = {};
  for (const entry of [...chart.entries].sort((a, b) => a.depth - b.depth)) {
    if (samePosition(position, entry.position)) ((units[entry.unit] ??= {})[entry.position] ??= []).push(names.get(entry.player_id) ?? entry.player_id);
  }
  return {
    league,
    team,
    derived: chart.derived ?? false,
    as_of: chart.effective_at,
    depth_chart: units,
    note: notes(
      Object.keys(units).length === 0 && noPosition(position, chart.entries.map((entry) => entry.position)),
      chart.derived &&
        (sportOf(league) === 'soccer'
          ? "Statpad worked out this likely lineup from the team's recent matches. It isn't a confirmed lineup."
          : "Statpad worked out this rotation from the team's recent games. It isn't a depth chart from the coach."),
    ),
  };
}

function noPosition(position: string | undefined, present: (string | null)[]): string {
  const positions = [...new Set(present.filter((value) => value !== null))].sort().join(', ');
  return positions
    ? `Nobody is listed at ${position}. The positions here are ${positions}.`
    : "Statpad has no player positions for this list, so it can't be filtered by position. Leave position out, or read the team's roster without game_id.";
}
