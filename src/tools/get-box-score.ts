import type { PeriodScore, PlayerGameStats, StatLine } from '@statpad/sdk';
import * as z from 'zod/v4';

import { fitCount, MAX_TOKENS, TARGET_TOKENS } from '../output.js';
import { fold } from '../text.js';
import { defineTool, gameIdArg, gameTeams, getGame, leagueArg, matchGameTeam, outputSchema, seqSchema, statLineSchema, teamRefSchema } from './common.js';

/** The stat that ranks a category's lines in the summary, best first. */
const RANK_BY: Record<string, string[]> = {
  passing: ['yards', 'touchdowns'],
  rushing: ['yards', 'touchdowns'],
  receiving: ['yards', 'receptions'],
  defensive: ['tackles', 'sacks'],
  interceptions: ['interceptions', 'yards'],
  fumbles: ['fumbles', 'lost'],
  kicking: ['points', 'field_goals_made'],
  punting: ['punts', 'yards'],
  kick_returns: ['yards', 'returns'],
  punt_returns: ['yards', 'returns'],
  soccer: ['total_goals', 'goal_assists', 'saves', 'shots_on_target', 'total_shots'],
  basketball: ['points', 'rebounds', 'assists'],
  batting: ['hits', 'rbi', 'runs'],
  pitching: ['outs_pitched', 'strikeouts'],
  skaters: ['goals', 'assists', 'shots_on_goal'],
  goalies: ['saves', 'shots_against'],
};

const KNOWN_CATEGORIES = Object.keys(RANK_BY);

const lineSchema = z.object({
  player: z.string(),
  player_id: z.string(),
  team: z.string().describe('Team abbreviation.'),
  jersey: z.string().optional(),
  position: z.string().optional(),
  stats: statLineSchema,
});

interface Line extends z.output<typeof lineSchema> {
  category: string;
}

export const getBoxScore = defineTool({
  name: 'get_box_score',
  title: 'Get a box score',
  description: `Get one game's box score: score by period, team totals and player stat lines grouped by category. Filter with team, a name, abbreviation or id; player, part of a name, ignoring accents; and category, such as ${KNOWN_CATEGORIES.join(', ')}. category narrows the team totals too, which have some categories of their own, such as offense, so leave it out to see them all. With no filter on a big game it returns the top lines of each category, sets truncated and says how to see the rest. In baseball, outs_pitched counts outs, so 17 is 5 2/3 innings. Some games have no team totals or score by period, and a note says so.`,
  input: z.object({
    league: leagueArg,
    game_id: gameIdArg,
    team: z.string().min(1).max(100).optional().describe('Only this team: its name, abbreviation or id, such as BUF.'),
    player: z.string().min(1).max(100).optional().describe('Only players whose name contains this, such as "allen".'),
    category: z
      .string()
      .regex(/^[a-z_]+$/)
      .optional()
      .describe(`Only this stat category, such as ${KNOWN_CATEGORIES.join(', ')}.`),
  }),
  output: outputSchema({
    league: z.string(),
    game_id: z.string(),
    status: z.string(),
    away: teamRefSchema,
    home: teamRefSchema,
    filters: z.object({ team: z.string().optional(), player: z.string().optional(), category: z.string().optional() }).optional(),
    score_by_period: z
      .array(z.object({ period: z.number(), type: z.string().optional().describe('overtime or shootout.'), away: z.number().optional(), home: z.number().optional() }))
      .optional(),
    team_totals: z.array(z.object({ team: z.string(), stats: z.record(z.string(), statLineSchema) })).optional().describe('By category, whose names differ from the player categories.'),
    lines: z.number().describe('How many player lines matched, before any trimming.'),
    categories: z.record(z.string(), z.array(lineSchema)),
    seq: seqSchema,
  }),
  async run({ league, game_id, team, player, category }, ctx) {
    const path = { league, game_id };
    const [detail, box, roster] = await Promise.all([
      getGame(ctx, league, game_id),
      ctx.request((signal) => ctx.statpad.statistics.getBoxScore({ path, signal })).then((r) => r.data),
      ctx.request((signal) => ctx.statpad.games.listGameRoster({ path, query: { limit: 500 }, signal })).then((r) => r.data),
    ]);
    const { index, away, home } = gameTeams(detail);
    const names = new Map(roster.players.map((p) => [p.id, p.full_name]));
    const entries = new Map(roster.data.map((entry) => [entry.player_id, entry]));

    const teamId = team === undefined ? undefined : matchGameTeam(team, away, home).id;

    const all = box.players.flatMap((stats) => linesOf(stats, names, entries, index.alias.bind(index)));
    const lines = all.filter(
      (line) =>
        (teamId === undefined || index.get(teamId)?.alias === line.team) &&
        (player === undefined || fold(line.player).includes(fold(player))) &&
        (category === undefined || line.category === category),
    );
    const filtered = team !== undefined || player !== undefined || category !== undefined;
    const totals =
      player === undefined
        ? box.teams
            .filter((entry) => teamId === undefined || entry.team_id === teamId)
            .map((entry) => ({
              team: index.alias(entry.team_id) ?? entry.team_id,
              stats: category === undefined ? entry.stats : Object.fromEntries(Object.entries(entry.stats).filter(([name]) => name === category)),
            }))
            .filter((entry) => Object.keys(entry.stats).length > 0)
        : [];
    const base = {
      league,
      game_id,
      status: detail.game.status,
      away,
      home,
      filters: filtered ? { team, player, category } : undefined,
      score_by_period: scoreByPeriod(box.period_scores, away.id),
      team_totals: totals.length > 0 ? totals : undefined,
      lines: lines.length,
      seq: box.seq,
    };

    const grouped = groupByCategory(lines);
    const longest = Math.max(0, ...Object.values(grouped).map((group) => group.length));
    const build = (perCategory: number) => ({ ...base, categories: topLines(grouped, perCategory) });
    const kept = fitCount(longest, filtered ? MAX_TOKENS : TARGET_TOKENS, build);
    const result = build(kept);

    if (lines.length === 0) {
      const present = [...new Set(all.map((line) => line.category))].join(', ');
      return { ...result, note: `No player line matched the filters. This game has these categories: ${present || 'none yet'}.` };
    }
    const missing = [box.teams.length === 0 && 'team totals', box.period_scores.length === 0 && 'score by period'].filter(Boolean);
    const note =
      missing.length > 0 && player === undefined && category === undefined
        ? `Statpad has no ${missing.join(' or ')} for this game.${box.teams.length === 0 ? " If you add up player lines for a team total, say that you did." : ''}`
        : undefined;
    if (kept < longest) {
      return {
        ...result,
        note,
        truncated: true,
        hint: `Showing the top ${kept} lines of each category. Filter by team, player or category to see every line.`,
      };
    }
    return { ...result, note };
  },
});

function scoreByPeriod(scores: PeriodScore[], awayId: string): { period: number; type?: string; away?: number; home?: number }[] | undefined {
  const periods = new Map<number, { period: number; type?: string; away?: number; home?: number }>();
  for (const { team_id, period, period_type, points } of scores) {
    const row = periods.get(period) ?? { period, ...(period_type === 'regular' ? {} : { type: period_type }) };
    row[team_id === awayId ? 'away' : 'home'] = points;
    periods.set(period, row);
  }
  return periods.size > 0 ? [...periods.values()].sort((a, b) => a.period - b.period) : undefined;
}

function linesOf(
  stats: PlayerGameStats,
  names: Map<string, string>,
  entries: Map<string, { jersey: string | null; position: string | null }>,
  alias: (id: string) => string | undefined,
): Line[] {
  const entry = entries.get(stats.player_id);
  return Object.entries(stats.stats).map(([category, line]) => ({
    category,
    player: names.get(stats.player_id) ?? stats.player_id,
    player_id: stats.player_id,
    team: alias(stats.team_id) ?? stats.team_id,
    jersey: entry?.jersey ?? undefined,
    position: entry?.position ?? undefined,
    stats: line,
  }));
}

function groupByCategory(lines: Line[]): Record<string, Line[]> {
  const order = (category: string) => {
    const at = KNOWN_CATEGORIES.indexOf(category);
    return at < 0 ? KNOWN_CATEGORIES.length : at;
  };
  const groups: Record<string, Line[]> = {};
  for (const line of [...lines].sort((a, b) => order(a.category) - order(b.category))) (groups[line.category] ??= []).push(line);
  for (const [category, group] of Object.entries(groups)) group.sort((a, b) => compareLines(category, a.stats, b.stats));
  return groups;
}

function compareLines(category: string, a: StatLine, b: StatLine): number {
  for (const key of RANK_BY[category] ?? []) {
    const diff = numeric(b[key]) - numeric(a[key]);
    if (diff !== 0) return diff;
  }
  return total(b) - total(a);
}

function numeric(value: number | string | undefined): number {
  return typeof value === 'number' ? value : 0;
}

function total(line: StatLine): number {
  return Object.values(line).reduce<number>((sum, value) => sum + numeric(value), 0);
}

function topLines(groups: Record<string, Line[]>, count: number): Record<string, z.output<typeof lineSchema>[]> {
  return Object.fromEntries(
    Object.entries(groups).map(([category, group]) => [category, group.slice(0, count).map(({ category: _, ...line }) => line)]),
  );
}
