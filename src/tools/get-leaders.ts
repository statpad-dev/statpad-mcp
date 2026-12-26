import * as z from 'zod/v4';

import { REQUEST_BUDGET, ToolInputError } from '../context.js';
import { currentSeason, leagueLabel, LOW_IS_BETTER, SEASON_STATS, sportOf } from '../coverage.js';
import { dropNulls, TARGET_TOKENS } from '../output.js';
import { defineTool, leagueArg, outputSchema, seasonArg, seasonTypeArg, teamRefSchema } from './common.js';
import { nextOffset, notes, offsetArg, resolveTeam, teamArg, unlessMissing } from './lookup.js';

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
    offset: offsetArg,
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
    next_offset: nextOffset,
  }),
  async run(args, ctx) {
    const { league, stat, season_type, min_games, qualifier, qualifier_min, limit, offset } = args;
    const category = args.category ?? categoryOf(league, stat);
    const season = args.season ?? currentSeason(league, ctx.now());
    const order = args.order ?? (LOW_IS_BETTER.has(stat) ? 'asc' : 'desc');
    const team = args.team === undefined ? undefined : await resolveTeam(ctx, league, args.team, 2);
    const wanted = offset + limit;
    const size = team ? PAGE : Math.min(PAGE, wanted + 1);
    const read = (cursor?: string) =>
      unlessMissing(
        ctx.request((signal) =>
          ctx.statpad.statistics.listLeaders({
            path: { league, year: season, season_type },
            query: {
              category,
              stat,
              order,
              limit: size,
              ...(min_games === undefined ? {} : { min_games }),
              ...(qualifier === undefined ? {} : { qualifier, qualifier_min: qualifier_min ?? 1 }),
              ...(cursor ? { cursor } : {}),
            },
            signal,
          }),
        ),
      ).then((response) => response?.data ?? { data: [], players: [], next_cursor: null });

    const [first, roster] = await Promise.all([
      read(),
      team ? ctx.request((signal) => ctx.statpad.teams.getTeamRoster({ path: { league, team_id: team.id }, query: { limit: PAGE }, signal })) : undefined,
    ]);
    const onTeam = roster && new Set(roster.data.data.map((entry) => entry.player_id));
    const pages = [first];
    const matched = () =>
      pages
        .flatMap((page) => page.data)
        .map((leader, index) => ({ ...leader, rank: index + 1 }))
        .filter((leader) => !onTeam || onTeam.has(leader.player_id));
    while (matched().length <= wanted && pages.at(-1)!.next_cursor !== null && ctx.requests < REQUEST_BUDGET) {
      pages.push(await read(pages.at(-1)!.next_cursor!));
    }

    const players = new Map(pages.flatMap((page) => page.players).map((player) => [player.id, player]));
    const all = matched();
    const leaders = all.slice(offset, wanted).map((leader) => ({
      rank: leader.rank,
      player: players.get(leader.player_id)?.full_name ?? leader.player_id,
      position: players.get(leader.player_id)?.primary_position ?? undefined,
      value: leader.value,
    }));
    const readCount = pages.reduce((sum, page) => sum + page.data.length, 0);
    const unread = pages.at(-1)!.next_cursor !== null;
    const base = dropNulls({ league, season, season_type, category, stat, order, team, leaders });

    if (readCount === 0) {
      const known = SEASON_STATS[sportOf(league) ?? 'football'][category]?.includes(stat);
      const minimum = min_games !== undefined || qualifier !== undefined;
      if (!known && !minimum) throw unknownStat(league, stat, category);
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
    const more = all.length > wanted || (!team && unread);
    return {
      ...base,
      ...(more ? { next_offset: wanted } : {}),
      note: notes(
        leaders.length === 0 && (team ? `Nobody on this team's current roster is ranked${offset > 0 ? ' past that offset' : ''}.` : `offset ${offset} is past the last player.`),
        team && 'These are the players on the current roster, with their totals for the whole season, games for other teams included.',
        team && unread && all.length <= wanted && `Only the league's first ${readCount} in this stat were checked.`,
        RATE.test(stat) &&
          min_games === undefined &&
          qualifier === undefined &&
          "No minimum was applied, so a player with few games or attempts can rank high. Pass min_games, or qualifier and qualifier_min, for the usual leaderboard.",
      ),
    };
  },
});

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

function unknownStat(league: string, stat: string, category?: string): ToolInputError {
  const sport = sportOf(league);
  return new ToolInputError(`Statpad has no ${leagueLabel(league)} season stat ${category ? `${category} ` : ''}${stat}. Use one of these codes.`, {
    stats: sport && (category && SEASON_STATS[sport][category] ? { [category]: SEASON_STATS[sport][category] } : SEASON_STATS[sport]),
  });
}
