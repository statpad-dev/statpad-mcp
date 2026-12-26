import type { Game, GameList, ListGamesData, LiveState } from '@statpad/sdk';
import * as z from 'zod/v4';

import { type CallContext, ToolInputError } from '../context.js';
import { fitCount, TARGET_TOKENS } from '../output.js';
import { displayName, TeamIndex, teamRef } from '../teams.js';
import { DEFAULT_TIME_ZONE, formatClock, isTimeZone, localParts, resolveDate } from '../time.js';
import { defineTool, leagueArg, outputSchema, type PeriodRules, periodLabel, periodRules, phaseView, teamRefSchema } from './common.js';
import { resolveTeam } from './lookup.js';

const MAX_RANGE_DAYS = 31;
const LIVE_STATUSES = new Set<Game['status']>(['inprogress', 'halftime', 'delayed']);
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const WEEK = /^(current|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const datetime = z.string().regex(DATETIME, 'Use an ISO 8601 datetime with a zone, such as 2026-11-08T00:00:00Z.');

const gameRow = z.object({
  id: z.string(),
  status: z.string(),
  phase: z.string().optional().describe('pregame, live, final, or off for a postponed, suspended or cancelled game.'),
  started: z.boolean().optional().describe('Whether play has begun. For a delayed or called-off game, false means no sign of play.'),
  scheduled_at: z.string().describe('Start time, UTC.'),
  local_time: z.string().optional().describe('Start time in tz, YYYY-MM-DD HH:MM.'),
  away: z.string(),
  home: z.string(),
  away_score: z.number().optional(),
  home_score: z.number().optional(),
  game_type: z.string(),
  neutral_site: z.boolean(),
  title: z.string().optional(),
  period: z.string().optional().describe('While live: the period as a scoreboard shows it, such as 2nd quarter, Top 9th, OT or Shootout.'),
  clock: z.string().optional().describe('While live: time left in the period, M:SS.'),
});

type TeamNames = { [K in `${'away' | 'home'}_team_${'market' | 'name'}`]?: string };
type ListedGame = Game & TeamNames;
type GamePage = Omit<GameList, 'data'> & { data: ListedGame[]; live_states?: LiveState[] };
type Mode = { date: string } | { from: string; to: string } | { week: 'current' } | { week_id: string };

const input = z
  .object({
    league: leagueArg,
    date: z
      .string()
      .regex(/^(\d{4}-\d{2}-\d{2}|today|yesterday|tomorrow)$/, 'Use YYYY-MM-DD, today, yesterday or tomorrow.')
      .optional()
      .describe('A schedule day in tz: YYYY-MM-DD, today, yesterday or tomorrow.'),
    from: datetime.optional().describe('Range start, an ISO 8601 datetime such as 2026-11-08T00:00:00Z. Inclusive.'),
    to: datetime.optional().describe(`Range end, an ISO 8601 datetime. Exclusive, at most ${MAX_RANGE_DAYS} days after from.`),
    live: z.boolean().optional().describe('true for the games in progress, at halftime or delayed right now.'),
    week: z
      .string()
      .regex(WEEK, 'Use current or a week id.')
      .optional()
      .describe("current for the league's current week, or a week id. Only leagues that play in weeks, nfl and ncaaf, have them."),
    week_number: z
      .number()
      .int()
      .min(0)
      .max(30)
      .optional()
      .describe("A regular-season week of the league's current season by number, such as 12. Only nfl and ncaaf. Costs one extra request."),
    team: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe('Only games this team plays: a team id from find_teams, or a name such as "Bills", which costs one extra request.'),
    tz: z
      .string()
      .default(DEFAULT_TIME_ZONE)
      .describe('IANA time zone for date, today, yesterday and tomorrow, and for local_time. Default America/New_York.'),
  })
  .superRefine((args, issues) => {
    const modes = [args.date !== undefined, args.from !== undefined || args.to !== undefined, args.live === true, args.week !== undefined, args.week_number !== undefined].filter(
      Boolean,
    ).length;
    if (modes !== 1) {
      issues.addIssue({ code: 'custom', message: 'Pass exactly one of date, from and to together, week, week_number, or live: true.' });
    }
    if ((args.from === undefined) !== (args.to === undefined)) {
      issues.addIssue({ code: 'custom', path: ['to'], message: 'from and to go together.' });
    }
    for (const key of ['from', 'to'] as const) {
      const value = args[key];
      if (value !== undefined && Number.isNaN(Date.parse(value))) {
        issues.addIssue({ code: 'custom', path: [key], message: `${key} is not a real date and time.` });
      }
    }
    if (args.from !== undefined && args.to !== undefined) {
      const span = Date.parse(args.to) - Date.parse(args.from);
      if (Number.isNaN(span)) return;
      if (!(span > 0)) issues.addIssue({ code: 'custom', path: ['to'], message: 'to must be after from.' });
      else if (span > MAX_RANGE_DAYS * 86_400_000) {
        issues.addIssue({ code: 'custom', path: ['to'], message: `from and to can be at most ${MAX_RANGE_DAYS} days apart.` });
      }
    }
    if (args.date && /^\d/.test(args.date) && Number.isNaN(Date.parse(`${args.date}T00:00:00Z`))) {
      issues.addIssue({ code: 'custom', path: ['date'], message: 'date is not a real calendar day.' });
    }
    if (!isTimeZone(args.tz)) {
      issues.addIssue({ code: 'custom', path: ['tz'], message: 'tz must be an IANA time zone, such as America/New_York or Europe/London.' });
    }
  });

export const findGames = defineTool({
  name: 'find_games',
  title: 'Find games',
  description:
    'List one league\'s games, with ids, status, start time, teams and scores, and the period and clock of a game in progress. Pass exactly one of: date, a schedule day in tz as YYYY-MM-DD, today, yesterday or tomorrow; from and to, ISO 8601 datetimes at most 31 days apart; week, current or a week id, for a league that plays in weeks, nfl or ncaaf, where current turns to the coming week on the Tuesday after Monday night; week_number, such as 12, for the same leagues; or live: true, which reads yesterday and today in tz and keeps the games in progress, at halftime or delayed, so a game that runs past midnight still shows. team narrows the list to one team. Statpad lists every game the league has published with both teams known, through the end of its season.',
  input,
  output: outputSchema({
    league: z.string(),
    tz: z.string(),
    date: z.string().optional().describe('The schedule day read, YYYY-MM-DD in tz.'),
    dates: z.array(z.string()).optional().describe('With live, the two schedule days read.'),
    from: z.string().optional(),
    to: z.string().optional(),
    live: z.boolean().optional(),
    week: z.literal('current').optional(),
    week_id: z.string().optional(),
    week_number: z.number().optional(),
    team: teamRefSchema.partial({ alias: true, name: true }).optional(),
    count: z.number().describe('How many games matched, before any trimming.'),
    games: z.array(gameRow),
  }),
  async run(args, ctx) {
    const { league, tz } = args;
    const team = args.team === undefined ? undefined : await resolveTeam(ctx, league, args.team, args.live || args.week_number !== undefined ? 2 : 1);
    const query = { tz, limit: 500, ...(team ? { team_id: team.id } : {}) };
    const now = ctx.now();
    const listGames = (mode: Mode) =>
      ctx
        .request((signal) =>
          ctx.statpad.games.listGames({ path: { league }, query: { ...query, ...mode } as ListGamesData['query'], signal }),
        )
        .then((r) => r.data as GamePage);

    let pages: GamePage[];
    let echo: { date?: string; dates?: string[]; from?: string; to?: string; live?: boolean; week?: 'current'; week_id?: string; week_number?: number };
    let upcoming: boolean;
    if (args.live) {
      const dates = [resolveDate('yesterday', now, tz), resolveDate('today', now, tz)];
      pages = await Promise.all(dates.map((date) => listGames({ date })));
      echo = { live: true, dates };
      upcoming = false;
    } else if (args.date !== undefined) {
      const date = resolveDate(args.date, now, tz);
      pages = [await listGames({ date })];
      echo = { date };
      upcoming = date >= resolveDate('today', now, tz);
    } else if (args.week !== undefined) {
      const mode = args.week.toLowerCase() === 'current' ? ({ week: 'current' } as const) : { week_id: args.week.toLowerCase() };
      pages = [await listGames(mode)];
      echo = mode;
      upcoming = 'week' in mode;
    } else if (args.week_number !== undefined) {
      const week_id = await weekId(ctx, league, args.week_number);
      pages = [await listGames({ week_id })];
      echo = { week_number: args.week_number, week_id };
      upcoming = false;
    } else {
      const range = { from: args.from!, to: args.to! };
      pages = [await listGames(range)];
      echo = range;
      upcoming = Date.parse(range.to) > now.getTime();
    }

    const teams = new TeamIndex(pages.flatMap((page) => page.teams));
    const seen = new Set<string>();
    const listed = pages
      .flatMap((page) => page.data)
      .filter((game) => !seen.has(game.id) && seen.add(game.id))
      .filter((game) => !args.live || LIVE_STATUSES.has(game.status));
    const playing = new Set(listed.filter((game) => LIVE_STATUSES.has(game.status)).map((game) => game.id));
    const states = new Map(
      pages
        .flatMap((page) => page.live_states ?? [])
        .filter((state) => playing.has(state.game_id))
        .map((state) => [state.game_id, state]),
    );
    const rules = states.size > 0 ? await periodRules(ctx, league) : undefined;
    const games = listed.map((game) => gameView(game, teams, tz, states.get(game.id), rules));
    const teamEcho = team ? { ...team, ...(teams.get(team.id) ? teamRef(teams.get(team.id)!) : {}) } : undefined;

    const build = (count: number) => ({ league, tz, ...echo, team: teamEcho, count: games.length, games: games.slice(0, count) });
    const kept = fitCount(games.length, TARGET_TOKENS, build);
    const result = build(kept);
    const more = pages.some((page) => page.next_cursor !== null);
    if (kept < games.length || more) {
      return {
        ...result,
        truncated: true,
        hint: `Showing ${kept} of ${more ? 'more than ' : ''}${games.length} games. Pass team, or a shorter from and to range, to narrow the list.`,
      };
    }
    if (games.length === 0) {
      if (args.live) return { ...result, note: 'No game in this league is in progress, at halftime or delayed right now.' };
      if (upcoming) {
        return {
          ...result,
          note: "Statpad lists every game the league has published with both teams known, so either nothing is scheduled then yet, or those games' teams aren't known yet.",
        };
      }
    }
    return result;
  },
});

async function weekId(ctx: CallContext, league: string, number: number): Promise<string> {
  const { data } = await ctx.request((signal) => ctx.statpad.games.listWeeks({ path: { league }, query: { season_type: 'REG' }, signal }));
  const week = data.data.find((entry) => entry.sequence === number);
  if (week) return week.id;
  const numbers = data.data.map((entry) => entry.sequence);
  throw new ToolInputError(
    numbers.length > 0
      ? `Statpad has no regular-season week ${number} in ${league} this season. It has weeks ${Math.min(...numbers)} to ${Math.max(...numbers)}. For a playoff game, pass a date.`
      : `Statpad has no regular-season weeks in ${league} yet.`,
  );
}

function gameView(
  game: ListedGame,
  teams: TeamIndex,
  tz: string,
  state: LiveState | undefined,
  rules: PeriodRules | undefined,
): z.output<typeof gameRow> {
  const local = localParts(new Date(game.scheduled_at), tz);
  return {
    id: game.id,
    status: game.status,
    ...phaseView(game),
    scheduled_at: game.scheduled_at,
    local_time: game.status === 'time_tbd' ? undefined : `${local.date} ${local.time}`,
    away: teamName(game.away_team_market, game.away_team_name) ?? teams.name(game.away_team_id) ?? game.away_team_id,
    home: teamName(game.home_team_market, game.home_team_name) ?? teams.name(game.home_team_id) ?? game.home_team_id,
    away_score: game.away_score ?? undefined,
    home_score: game.home_score ?? undefined,
    game_type: game.game_type,
    neutral_site: game.neutral_site,
    title: game.title ?? undefined,
    period: state ? periodLabel(rules, game, state) : undefined,
    clock: state && state.clock_seconds !== null ? formatClock(state.clock_seconds) : undefined,
  };
}

function teamName(market: string | undefined, name: string | undefined): string | undefined {
  return name ? displayName({ market: market ?? '', name }) : undefined;
}

