import type { BaseballSituation, Game, GameDetail, League, LiveState, Play } from '@statpad/sdk';
import * as z from 'zod/v4';

import { type CallContext, REQUEST_BUDGET, ToolInputError } from '../context.js';
import { dropNulls } from '../output.js';
import { TeamIndex, type TeamRef, teamRef } from '../teams.js';
import { fold } from '../text.js';
import { formatClock, formatExactClock } from '../time.js';

export interface Tool<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
  run(args: z.output<I>, ctx: CallContext): Promise<z.output<O>>;
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(tool: Tool<I, O>): Tool<I, O> {
  return tool;
}

export const leagueArg = z
  .string()
  .regex(/^[a-z][a-z0-9]*$/, 'A league alias is lowercase letters and digits, such as nfl.')
  .describe('League alias, such as nfl, ncaaf, nba, ncaab or epl. list_leagues returns the leagues this key can read.');

export const gameIdArg = z.guid().describe('Game id, from find_games.');

export const seasonArg = z.number().int().min(1900).max(2100).optional();

export const seasonTypeArg = z.enum(['REG', 'PST']);

export const teamRefSchema = z.object({ id: z.string(), alias: z.string(), name: z.string() });

/** A number or a string, as anyOf so single-type schema dialects can read it. */
const scalar = z.union([z.number(), z.string().describe('A value Statpad defines as text.')]);

export const statLineSchema = z.record(z.string(), scalar);

export const seqSchema = z
  .number()
  .int()
  .describe("The game's change-stream position this result reflects. Pass it to get_plays as after_seq for what changed since.");

/** Every output shares these optional fields. */
export function outputSchema<S extends z.ZodRawShape>(shape: S) {
  return z.object({
    ...shape,
    truncated: z.boolean().optional().describe('True when the result was trimmed to fit the response size budget.'),
    hint: z.string().optional().describe('How to get what the trimmed result left out.'),
    note: z.string().optional(),
    warning: z.string().optional().describe("Set when the account's request allowance is nearly used up."),
  });
}

export const liveStateSchema = z.object({
  period: z.number().optional(),
  period_half: z.string().optional(),
  clock: z.string().optional().describe('Time left in the period, M:SS.'),
  possession: z.string().optional(),
  away_score: z.number().optional(),
  home_score: z.number().optional(),
  clock_running: z.boolean().optional(),
  football: z.record(z.string(), scalar).optional().describe('Down, distance, yard line and timeouts.'),
  soccer: z.record(z.string(), scalar).optional().describe('Minute, stoppage time, formations, red cards and shoot-out score.'),
  basketball: z.record(z.string(), scalar).optional().describe('Timeouts and fouls.'),
  hockey: z.record(z.string(), scalar).optional().describe('Shootout goals, once a shootout starts.'),
  baseball: z.record(z.string(), scalar).optional().describe('The count, outs and the runner on each base, by name.'),
  updated_at: z.string().describe('When Statpad last updated the live state. Quote it as the freshness of the data.'),
});

export const playSchema = z.object({
  id: z.string().optional(),
  op: z.enum(['upsert', 'delete']).optional(),
  period: z.number().optional(),
  period_half: z.string().optional().describe('top or bottom of the inning in baseball.'),
  clock: z.string().optional().describe('Time left in the period, or the minute in soccer. NBA and WNBA plays can show tenths in the last minute, as in 0:46.4.'),
  team: z.string().optional(),
  type: z.string().optional(),
  description: z.string().optional(),
  away_score: z.number().optional(),
  home_score: z.number().optional(),
  points: z
    .number()
    .optional()
    .describe("Points the play scored. A football touchdown's include the try when the feed files it in the same play: 7 after a made kick, 8 after a two-point conversion, 6 when the try failed."),
  scoring_team: z.string().optional().describe("The team the points went to, set only when it isn't team, as on a pick-six or a safety."),
  team_heave: z
    .boolean()
    .optional()
    .describe("True for a missed end-of-period heave the NBA charges to the team: it isn't in the shooter's attempts or the team's total. It is missing on every other play, and on a miss in a period's last seconds that isn't classified yet, so say that attempt counts may change when there is one."),
  pass_result: z
    .string()
    .optional()
    .describe('NFL and college football: how a pass play ended: complete, incomplete, intercepted or sacked. A sack is not a pass attempt, so leave sacks out of completion rates. Intentional grounding is sacked in college and incomplete in the NFL.'),
  pass_depth: z.string().optional().describe("short or deep, as the official scorer calls the throw. It isn't a fixed distance."),
  pass_direction: z.string().optional().describe('left, middle or right, as the offense faces.'),
  air_yards: z.number().optional().describe('How far past the line of scrimmage a completed pass was caught, negative behind it.'),
  rush_direction: z.string().optional().describe('left, middle or right, as the offense faces. Scrambles are runs.'),
  rush_gap: z.string().optional().describe('NFL: the lineman a run to the left or right went by: end, tackle or guard.'),
  snap_alignment: z
    .string()
    .optional()
    .describe("shotgun when the play text says so. When it's missing, the text doesn't say how the offense lined up or a penalty wiped out the play: that doesn't mean under center."),
  foul_type: z.string().optional().describe('NBA and WNBA: the kind of foul, such as shooting, personal, loose_ball, offensive, take or flagrant_1. College plays never say.'),
  turnover_type: z
    .string()
    .optional()
    .describe('Basketball: how the ball was lost, such as bad_pass, lost_ball, traveling or shot_clock. In college, bad_pass_or_lost_ball covers both.'),
  review_result: z.string().optional().describe('Whether the call stood after a review: upheld or overturned.'),
  penalty_infraction: z.string().optional().describe('NHL: what a penalty was for, such as tripping or hooking. Missing on one that gives only a severity, such as a misconduct.'),
  stoppage_reason: z.string().optional().describe('NHL: why play stopped, such as icing, offside, goalie_freeze or tv_timeout.'),
  miss_type: z.string().optional().describe('NHL: where a missed shot went, such as wide_left, high or crossbar.'),
  review_decision: z
    .string()
    .optional()
    .describe('Soccer: what stands after a video review: goal, no_goal, penalty, no_penalty, card_upgraded, card_changed or no_red_card. It is missing on other plays and when the decision is not known, as for most reviews before December 30, 2026. Missing never means that nothing changed.'),
  field_x: z.number().optional().describe('MLB: about where a ball in play was fielded or landed, in feet from home plate toward right field, negative toward left.'),
  field_y: z.number().optional().describe('MLB: the same, in feet from home plate toward center field.'),
});

export type PlayView = z.output<typeof playSchema>;

/** The teams of a game, from its detail read. */
export function gameTeams(detail: GameDetail): { index: TeamIndex; away: TeamRef; home: TeamRef } {
  return {
    index: new TeamIndex([detail.away_team, detail.home_team]),
    away: teamRef(detail.away_team),
    home: teamRef(detail.home_team),
  };
}

/**
 * How to show a game and whether play has begun, which `@statpad/sdk` 0.1.3's types don't have yet.
 * Both are left out when the API doesn't send them.
 */
export function phaseView(game: object): { phase?: string; started?: boolean } {
  const { phase, started } = game as { phase?: string; started?: boolean };
  return { phase, started };
}

export async function getGame(ctx: CallContext, league: string, gameId: string): Promise<GameDetail> {
  const { data } = await ctx.request((signal) => ctx.statpad.games.getGame({ path: { league, game_id: gameId }, signal }));
  return data;
}

/** The full names of the players in a game, by player id, from its roster. */
export async function playerNames(ctx: CallContext, league: string, gameId: string): Promise<Map<string, string>> {
  const { data } = await ctx.request((signal) => ctx.statpad.games.listGameRoster({ path: { league, game_id: gameId }, query: { limit: 500 }, signal }));
  return new Map(data.players.map((player) => [player.id, player.full_name]));
}

/** Whether a live state has a baseball runner on base, whose name needs the game's roster. */
export function hasRunners(state: LiveState | null | undefined): boolean {
  const bases = state?.baseball;
  return Boolean(bases && (bases.on_first || bases.on_second || bases.on_third));
}

/** The side of a game that team names, by id, abbreviation, name or whole words of the name that only one side has. */
export function matchGameTeam(team: string, away: TeamRef, home: TeamRef): TeamRef {
  const wanted = fold(team);
  const exact = [away, home].find((side) => side.id === team || fold(side.alias) === wanted || fold(side.name) === wanted);
  if (exact) return exact;
  const partial = [away, home].filter((side) => ` ${fold(side.name)} `.includes(` ${wanted} `));
  if (partial.length === 1) return partial[0]!;
  if (partial.length === 2) throw new ToolInputError(`"${team}" matches both teams, ${away.alias} (${away.name}) and ${home.alias} (${home.name}). Pass one abbreviation.`);
  throw new ToolInputError(`"${team}" isn't in this game. The teams are ${away.alias} (${away.name}) and ${home.alias} (${home.name}).`);
}

/** What periodLabel needs from a league. */
export type PeriodRules = Pick<League, 'sport' | 'period_kind' | 'regulation_periods'>;

/** League period rules by alias. They don't depend on the key, so every call shares them. */
const periodRulesByLeague = new Map<string, PeriodRules>();

export function rememberLeagues(leagues: readonly League[]): void {
  for (const { alias, sport, period_kind, regulation_periods } of leagues) {
    periodRulesByLeague.set(alias, { sport, period_kind, regulation_periods });
  }
}

export function forgetLeagues(): void {
  periodRulesByLeague.clear();
}

/**
 * A league's period rules, from memory or one listLeagues request. Undefined when the call has
 * no request left, the request fails or the key can't see the league.
 */
export async function periodRules(ctx: CallContext, league: string): Promise<PeriodRules | undefined> {
  const known = periodRulesByLeague.get(league);
  if (known || ctx.requests >= REQUEST_BUDGET) return known;
  try {
    const { data } = await ctx.request((signal) => ctx.statpad.leagues.listLeagues({ signal }));
    rememberLeagues(data.data);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return undefined;
  }
  return periodRulesByLeague.get(league);
}

const ORDINAL_SUFFIXES: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });
const ordinal = (n: number) => `${n}${ORDINAL_SUFFIXES[ordinalRules.select(n)] ?? 'th'}`;

/**
 * A period as a scoreboard shows it, such as 2nd quarter, Top 9th, OT or Shootout, by the rules
 * in Statpad's scoreboard guide. Without the league's rules, Period N, or the half-inning when
 * period_half says it is baseball.
 */
export function periodLabel(
  rules: PeriodRules | undefined,
  game: Pick<Game, 'game_type'>,
  state: Pick<LiveState, 'period' | 'period_half'>,
): string | undefined {
  const period = state.period;
  if (period === null) return undefined;
  const baseball = rules ? rules.sport === 'baseball' : state.period_half !== null;
  if (baseball) return `${state.period_half === 'top' ? 'Top' : 'Bottom'} ${ordinal(period)}`;
  if (!rules) return `Period ${period}`;
  if (period <= rules.regulation_periods) return `${ordinal(period)} ${rules.period_kind}`;
  if (rules.sport === 'soccer') return period === 5 ? 'Penalties' : 'Extra time';
  if (rules.sport === 'hockey' && period === 5 && game.game_type !== 'playoff') return 'Shootout';
  const overtime = period - rules.regulation_periods;
  return overtime === 1 ? 'OT' : `${overtime}OT`;
}

export function liveStateView(state: LiveState, teams: TeamIndex, players?: Map<string, string>): z.output<typeof liveStateSchema> {
  return dropNulls({
    period: state.period ?? undefined,
    period_half: state.period_half ?? undefined,
    clock: state.clock_seconds === null ? undefined : formatClock(state.clock_seconds),
    possession: teams.name(state.possession_team_id),
    away_score: state.away_score,
    home_score: state.home_score,
    clock_running: state.clock_running || undefined,
    football: situation(state.football),
    soccer: situation(state.soccer),
    basketball: situation(state.basketball),
    hockey: situation(state.hockey),
    baseball: situation(state.baseball ? namedRunners(state.baseball, players) : null),
    updated_at: state.updated_at,
  });
}

function namedRunners(bases: BaseballSituation, players: Map<string, string> | undefined): BaseballSituation {
  const name = (id: string | null) => (id === null ? null : (players?.get(id) ?? id));
  return { ...bases, on_first: name(bases.on_first), on_second: name(bases.on_second), on_third: name(bases.on_third) };
}

function situation(block: object | null | undefined): Record<string, number | string> | undefined {
  if (!block) return undefined;
  const filled = dropNulls(block) as Record<string, number | string>;
  return Object.keys(filled).length > 0 ? filled : undefined;
}

/** A play as the model reads it: when, who, what, and the score after it. */
export function playView(play: Play, teams: TeamIndex): PlayView {
  return dropNulls({
    period: play.period,
    period_half: play.period_half ?? undefined,
    clock: playClock(play),
    team: teams.name(play.team_id),
    type: play.type,
    description: play.description ?? undefined,
    away_score: play.away_score ?? undefined,
    home_score: play.home_score ?? undefined,
    points: play.is_scoring ? (play.points ?? undefined) : undefined,
    scoring_team: scoringTeam(play, teams),
    team_heave: basketballExtras(play).is_team_heave || undefined,
    ...footballAction(play),
    ...basketballText(play),
    ...hockeyText(play),
    ...soccerReview(play),
    ...ballInPlay(play),
  });
}

/** What a football play's snap was. All but `air_yards` are fields `@statpad/sdk` 0.4.0's types don't have yet. */
function footballAction(play: Play) {
  const football = (play.football ?? {}) as Partial<Record<'pass_result' | 'pass_depth' | 'pass_direction' | 'rush_direction' | 'rush_gap' | 'snap_alignment', string | null>> & {
    air_yards?: number | null;
  };
  return {
    pass_result: football.pass_result ?? undefined,
    pass_depth: football.pass_depth ?? undefined,
    pass_direction: football.pass_direction ?? undefined,
    air_yards: football.air_yards ?? undefined,
    rush_direction: football.rush_direction ?? undefined,
    rush_gap: football.rush_gap ?? undefined,
    snap_alignment: football.snap_alignment ?? undefined,
  };
}

/** What a basketball play's text says, in fields `@statpad/sdk` 0.4.0's types don't have yet. */
function basketballText(play: Play) {
  const basketball = (play.basketball ?? {}) as Partial<Record<'foul_type' | 'turnover_type' | 'review_result', string | null>>;
  return {
    foul_type: basketball.foul_type ?? undefined,
    turnover_type: basketball.turnover_type ?? undefined,
    review_result: basketball.review_result ?? undefined,
  };
}

/** What a hockey play's text says, in fields `@statpad/sdk` 0.4.0's types don't have yet. The description names a goal's assists. */
function hockeyText(play: Play) {
  const hockey = (play.hockey ?? {}) as Partial<Record<'penalty_infraction' | 'stoppage_reason' | 'miss_type', string | null>>;
  return {
    penalty_infraction: hockey.penalty_infraction ?? undefined,
    stoppage_reason: hockey.stoppage_reason ?? undefined,
    miss_type: hockey.miss_type ?? undefined,
  };
}

/** What a soccer video review decided, in fields `@statpad/sdk` 0.4.0's types don't have yet. */
function soccerReview(play: Play) {
  const soccer = play.soccer as Partial<Record<'review_result' | 'review_decision', string | null>> | null | undefined;
  return soccer ? { review_result: soccer.review_result ?? undefined, review_decision: soccer.review_decision ?? undefined } : {};
}

/** Where a baseball pitch put in play went, in fields `@statpad/sdk` 0.4.0's types don't have yet. The description names who scored and came in. */
function ballInPlay(play: Play) {
  const pitch = play.baseball?.pitch as Partial<Record<'field_x' | 'field_y', number | null>> | null | undefined;
  return pitch ? { field_x: pitch.field_x ?? undefined, field_y: pitch.field_y ?? undefined } : {};
}

/** The basketball fields `@statpad/sdk` 0.4.0's types don't have yet. */
function basketballExtras(play: Play): { is_team_heave?: boolean | null; clock_seconds_exact?: number | null } {
  return (play.basketball ?? {}) as { is_team_heave?: boolean | null; clock_seconds_exact?: number | null };
}

/** The team a football play's points went to, when Statpad says it isn't the team with the ball. */
function scoringTeam(play: Play, teams: TeamIndex): string | undefined {
  const id = (play.football as { scoring_team_id?: string | null } | null | undefined)?.scoring_team_id;
  return play.is_scoring && id && id !== play.team_id ? teams.name(id) : undefined;
}

function playClock(play: Play): string | undefined {
  if (play.soccer) {
    const { minute, added_minute: added } = play.soccer;
    if (minute === null) return undefined;
    return added ? `${minute}+${added}'` : `${minute}'`;
  }
  const exact = basketballExtras(play).clock_seconds_exact;
  if (typeof exact === 'number') return formatExactClock(exact);
  return play.clock_seconds === null ? undefined : formatClock(play.clock_seconds);
}
