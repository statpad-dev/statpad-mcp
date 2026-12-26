import * as z from 'zod/v4';

import { REQUEST_BUDGET, ToolInputError } from '../context.js';
import { currentSeason, leagueLabel, LOW_IS_BETTER, SEASON_STATS, sportOf } from '../coverage.js';
import { dropNulls, TARGET_TOKENS } from '../output.js';
import { defineTool, leagueArg, outputSchema, seasonArg, seasonTypeArg, teamRefSchema } from './common.js';
import { cursorArg, nextCursor, notes, resolveTeam, teamArg, unlessMissing } from './lookup.js';

const PAGE = 500;
const MAX_LIMIT = 50;
const RATE = /_pct$|_per_|average$|^(rating|era|whip|avg|obp|slg|ops)$/;
const PHASES: Record<string, string> = { PRE: 'preseason', REG: 'regular season', PST: 'postseason', PIT: 'play-in tournament', AST: 'all-star games' };

const code = z.string().regex(/^[a-z0-9_]+$/, 'Use a stat code, lowercase with underscores.');

export const getLeaders = defineTool({
  name: 'get_leaders',
  title: 'Get season leaders',
  description:
    'Rank a league\'s players, or one team\'s, by a season stat. Common stats by category: football passing, rushing and receiving: yards, touchdowns; defensive: tackles, sacks; interceptions: interceptions; scoring: points, touchdowns. basketball: points_per_game, rebounds_per_game, assists_per_game, three_point_pct. baseball batting: avg, home_runs, rbi, ops; pitching: era, wins, strikeouts. hockey skaters: points, goals, assists; goalies: wins, save_pct, goals_against_average. soccer: total_goals, goal_assists, clean_sheet. An unknown stat returns the list of codes. era, whip and goals_against_average rank from the lowest.',
  input: z.object({
    league: leagueArg,
    stat: code.describe('Stat code, such as yards, points_per_game or total_goals.'),
    category: code.optional().describe('Stat category, such as passing. Needed when the stat is in several.'),
    team: teamArg.describe("Only players on this team's current roster: name, abbreviation or id. In ncaab, an id from find_teams."),
    season: seasonArg.describe('The year the season starts. Default the current season.'),
    season_type: seasonTypeArg.default('REG').describe('REG, the regular season, or PST, the postseason. ncaaf keeps bowls and playoffs in REG.'),
    min_games: z.number().int().min(0).optional(),
    qualifier: code.optional().describe('A second stat in the category that a player needs qualifier_min of, such as att, shots_against or three_points_att.'),
    qualifier_min: z.number().min(0).optional(),
    order: z.enum(['desc', 'asc']).optional(),
    limit: z.number().int().min(1).max(MAX_LIMIT).default(10),
    cursor: cursorArg,
  }),
  output: outputSchema({
    league: z.string(),
    season: z.number(),
    season_type: z.string(),
    category: z.string(),
    stat: z.string(),
    order: z.string(),
    team: teamRefSchema.partial({ alias: true, name: true }).optional(),
    leaders: z.array(z.object({ rank: z.number().describe('Rank in the league.'), player: z.string(), position: z.string().optional(), value: z.number() })),
    next_cursor: nextCursor,
  }),
  async run(args, ctx) {
    const { league, stat, season_type, min_games, qualifier, qualifier_min, limit } = args;
    const category = args.category ?? categoryOf(league, stat);
    const season = args.season ?? currentSeason(league, ctx.now());
    const order = args.order ?? (LOW_IS_BETTER.has(stat) ? 'asc' : 'desc');
    const start = args.cursor === undefined ? { rank: 0, skip: 0 } : parsePosition(args.cursor);
    const team = args.team === undefined ? undefined : await resolveTeam(ctx, league, args.team, 2);
    const read = (cursor?: string) =>
      unlessMissing(
        ctx.request((signal) =>
          ctx.statpad.statistics.listLeaders({
            path: { league, year: season, season_type },
            query: {
              category,
              stat,
              order,
              limit: team ? PAGE : limit,
              ...(min_games === undefined ? {} : { min_games }),
              ...(qualifier === undefined ? {} : { qualifier, qualifier_min: qualifier_min ?? 1 }),
              ...(cursor ? { cursor } : {}),
            },
            signal,
          }),
        ),
      ).then((response) => response?.data ?? { data: [], players: [], next_cursor: null });

    const [first, roster] = await Promise.all([
      read(start.at),
      team ? ctx.request((signal) => ctx.statpad.teams.getTeamRoster({ path: { league, team_id: team.id }, query: { limit: PAGE }, signal })) : undefined,
    ]);
    const onTeam = roster && new Set(roster.data.data.map((entry) => entry.player_id));
    const leaders: { rank: number; player: string; position?: string; value: number }[] = [];
    let page = first;
    let { rank, skip, at }: Position = start;
    let next: Position | undefined;
    for (;;) {
      const players = new Map(page.players.map((player) => [player.id, player]));
      const matches = page.data.map((leader, index) => ({ ...leader, index })).filter(({ index, player_id }) => index >= skip && (!onTeam || onTeam.has(player_id)));
      const taken = matches.slice(0, limit - leaders.length);
      leaders.push(
        ...taken.map(({ player_id, value, index }) => ({
          rank: rank + index + 1,
          player: players.get(player_id)?.full_name ?? player_id,
          position: players.get(player_id)?.primary_position ?? undefined,
          value,
        })),
      );
      if (matches.length > taken.length) {
        next = { rank, skip: taken.at(-1)!.index + 1, at };
        break;
      }
      rank += page.data.length;
      if (page.next_cursor === null) break;
      skip = 0;
      at = page.next_cursor;
      if (leaders.length === limit || ctx.requests >= REQUEST_BUDGET) {
        next = { rank, skip, at };
        break;
      }
      page = await read(at);
    }
    const base = dropNulls({ league, season, season_type, category, stat, order, team, leaders });

    if (rank === 0 && !next) {
      const known = SEASON_STATS[sportOf(league) ?? 'football'][category]?.includes(stat);
      const minimum = min_games !== undefined || qualifier !== undefined;
      if (!known && !minimum) throw unknownStat(league, stat, `${category}, ${season} ${PHASES[season_type]}`, category);
      return {
        ...base,
        note: notes(
          minimum
            ? `No player meets that minimum, or Statpad has no ${leagueLabel(league)} stats for the ${season} ${PHASES[season_type]}.`
            : `Statpad has no ${leagueLabel(league)} season stats for the ${season} ${PHASES[season_type]}.`,
          league === 'ncaaf' && season_type === 'PST' && 'College football totals cover the whole season, bowls and playoff included, under REG.',
        ),
      };
    }
    const unread = team && next && leaders.length < limit;
    return {
      ...base,
      ...(next ? { next_cursor: [next.rank, next.skip, next.at ?? ''].join('.') } : {}),
      note: notes(
        unread && `This call read the league's players down to rank ${rank}, so ${leaders.length === 0 ? 'the team may have players' : 'more of the team may be'} further down. Pass next_cursor as cursor to read on.`,
        leaders.length === 0 && !unread && (team ? `${args.cursor ? 'Nobody else' : 'Nobody'} on this team's current roster is ranked.` : 'There are no more players.'),
        team && 'These are the players on the current roster, with their totals for the whole season, games for other teams included.',
        RATE.test(stat) &&
          min_games === undefined &&
          qualifier === undefined &&
          "No minimum was applied, so a player with few games or attempts can rank high. Pass min_games, or qualifier and qualifier_min, for the usual leaderboard.",
      ),
    };
  },
});

/** Where the next result starts: `skip` rows into the page at API cursor `at`, whose first row follows league rank `rank`. */
interface Position {
  rank: number;
  skip: number;
  at?: string | undefined;
}

function parsePosition(cursor: string): Position {
  const [, rank, skip, at] = /^(\d{1,7})\.(\d{1,3})\.(.*)$/.exec(cursor) ?? [];
  if (rank === undefined) throw new ToolInputError('That cursor is not from get_leaders. Pass next_cursor from its previous result, with the same other arguments.');
  return { rank: Number(rank), skip: Number(skip), at: at || undefined };
}

/** The one category of the league's sport that has the stat. */
function categoryOf(league: string, stat: string): string {
  const sport = sportOf(league);
  if (!sport) throw new ToolInputError(`Pass category as well as stat for ${league}.`);
  const categories = Object.keys(SEASON_STATS[sport]);
  if (categories.length === 1) return categories[0]!;
  const having = categories.filter((category) => SEASON_STATS[sport][category]!.includes(stat));
  if (having.length === 1) return having[0]!;
  if (having.length === 0) throw unknownStat(league, stat);
  throw new ToolInputError(`${stat} is in more than one category. Pass category as one of these.`, { categories: having });
}

function unknownStat(league: string, stat: string, asked?: string, category?: string): ToolInputError {
  const sport = sportOf(league);
  const message = asked
    ? `Statpad has no ${leagueLabel(league)} players for ${stat} (${asked}). If ${stat} isn't a stat code, use one of these.`
    : `${stat} isn't one of the usual ${leagueLabel(league)} season stat codes. Use one of these, or pass category too if you know Statpad has it.`;
  return new ToolInputError(message, {
    stats: sport && (category && SEASON_STATS[sport][category] ? { [category]: SEASON_STATS[sport][category] } : SEASON_STATS[sport]),
  });
}
