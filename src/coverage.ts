/**
 * What Statpad covers, league by league, for the instructions, the tool descriptions and the notes
 * on empty results. test/coverage.test.ts checks the lists against the API spec @statpad/sdk ships,
 * the README and the evals, and the live test checks LEAGUES against the API.
 */

export type Sport = 'football' | 'basketball' | 'baseball' | 'hockey' | 'soccer';

export interface LeagueInfo {
  label: string;
  sport: Sport;
  /** Set for a league whose season is played within one calendar year. */
  calendarYear?: boolean;
}

export const LEAGUES: Record<string, LeagueInfo> = {
  nfl: { label: 'NFL', sport: 'football' },
  ncaaf: { label: 'NCAA football', sport: 'football' },
  nba: { label: 'NBA', sport: 'basketball' },
  ncaab: { label: "NCAA men's basketball", sport: 'basketball' },
  wnba: { label: 'WNBA', sport: 'basketball', calendarYear: true },
  mlb: { label: 'MLB', sport: 'baseball', calendarYear: true },
  nhl: { label: 'NHL', sport: 'hockey' },
  epl: { label: 'Premier League', sport: 'soccer' },
  laliga: { label: 'LaLiga', sport: 'soccer' },
  bundesliga: { label: 'Bundesliga', sport: 'soccer' },
  seriea: { label: 'Serie A', sport: 'soccer' },
  ligue1: { label: 'Ligue 1', sport: 'soccer' },
  ucl: { label: 'Champions League', sport: 'soccer' },
  uel: { label: 'Europa League', sport: 'soccer' },
  ligamx: { label: 'Liga MX', sport: 'soccer' },
  mls: { label: 'MLS', sport: 'soccer', calendarYear: true },
  nwsl: { label: 'NWSL', sport: 'soccer', calendarYear: true },
};

export const INJURY_LEAGUES = ['nfl', 'ncaaf', 'nba', 'ncaab', 'wnba', 'mlb', 'nhl', 'mls', 'nwsl'];

/** Leagues with announced transactions. */
export const ANNOUNCED_TRANSACTION_LEAGUES = ['nfl', 'nba', 'wnba', 'mlb', 'nhl'];

/** Leagues whose transactions Statpad works out from its team rosters. */
export const DERIVED_TRANSACTION_LEAGUES = ['epl', 'laliga', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'mls', 'nwsl'];

/** Leagues whose transactions are transfer portal moves. */
export const PORTAL_TRANSACTION_LEAGUES = ['ncaaf'];

export const TRANSACTION_LEAGUES = [...ANNOUNCED_TRANSACTION_LEAGUES, ...PORTAL_TRANSACTION_LEAGUES, ...DERIVED_TRANSACTION_LEAGUES];

/** The league as prose names it, or its alias when Statpad has added it since this release. */
export function leagueLabel(league: string): string {
  return LEAGUES[league]?.label ?? league;
}

export function sportOf(league: string): Sport | undefined {
  return LEAGUES[league]?.sport;
}

/** The year the league's current season started, or its latest one between seasons. */
export function currentSeason(league: string, now: Date): number {
  const year = now.getUTCFullYear();
  return LEAGUES[league]?.calendarYear || now.getUTCMonth() >= 6 ? year : year - 1;
}

const FOOTBALL_RETURNS = ['returns', 'yards', 'yards_per_return', 'longest', 'touchdowns'];
const FOOTBALL_USE = ['yards_per_game', 'first_downs', 'big_plays', 'fumbles', 'fumbles_lost'];

/**
 * The season stat codes of each sport by category. get_leaders finds the category of a stat with
 * them and lists them when Statpad has no such stat. A code missing here still works with its category,
 * so goalies leave out goals, assists, points and penalty_minutes, which people ask for of skaters.
 */
export const SEASON_STATS: Record<Sport, Record<string, string[]>> = {
  football: {
    passing: ['yards', 'touchdowns', 'interceptions', 'completions', 'att', 'completion_pct', 'rating', 'yards_per_attempt', 'yards_per_game', 'sacks', 'sack_yards_lost', 'longest'],
    rushing: ['yards', 'touchdowns', 'att', 'yards_per_attempt', 'longest', ...FOOTBALL_USE],
    receiving: ['yards', 'receptions', 'touchdowns', 'targets', 'yards_per_reception', 'yards_after_catch', 'longest', ...FOOTBALL_USE],
    defensive: ['tackles', 'solo_tackles', 'assist_tackles', 'sacks', 'sack_yards', 'tackles_for_loss', 'passes_defended', 'forced_fumbles', 'fumbles_recovered', 'fumble_touchdowns'],
    interceptions: ['interceptions', 'yards', 'touchdowns', 'longest'],
    kicking: [
      'field_goals_made', 'field_goal_attempts', 'field_goal_pct', 'longest_field_goal', 'extra_points_made', 'extra_point_attempts', 'extra_point_pct',
      ...['1_19', '20_29', '30_39', '40_49', '50_plus'].flatMap((yards) => [`field_goals_made_${yards}`, `field_goal_attempts_${yards}`]),
    ],
    punting: ['punts', 'yards', 'gross_average', 'net_average', 'inside_20', 'touchbacks', 'longest', 'blocked', 'fair_catches', 'returns', 'return_yards', 'return_average'],
    kick_returns: FOOTBALL_RETURNS,
    punt_returns: [...FOOTBALL_RETURNS, 'fair_catches'],
    scoring: ['points', 'points_per_game', 'touchdowns', 'rushing_touchdowns', 'receiving_touchdowns', 'return_touchdowns', 'field_goals', 'extra_points', 'two_point_conversions'],
  },
  basketball: {
    basketball: [
      'points_per_game', 'rebounds_per_game', 'assists_per_game', 'steals_per_game', 'blocks_per_game', 'turnovers_per_game', 'minutes_per_game',
      'points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers', 'minutes', 'personal_fouls',
      'field_goal_pct', 'three_point_pct', 'free_throw_pct', 'field_goals_made', 'field_goals_att', 'three_points_made', 'three_points_att', 'free_throws_made', 'free_throws_att',
      'three_points_made_per_game', 'three_points_att_per_game', 'field_goals_att_per_game', 'free_throws_att_per_game', 'field_goals_made_per_game', 'free_throws_made_per_game', 'personal_fouls_per_game', 'double_doubles', 'triple_doubles', 'technical_fouls', 'flagrant_fouls', 'ejections',
    ],
  },
  baseball: {
    batting: ['avg', 'home_runs', 'rbi', 'hits', 'runs', 'at_bats', 'walks', 'strikeouts', 'doubles', 'triples', 'stolen_bases', 'total_bases', 'obp', 'slg', 'ops'],
    pitching: ['era', 'whip', 'wins', 'losses', 'saves', 'holds', 'strikeouts', 'strikeouts_per_9', 'outs_pitched', 'games_started', 'quality_starts', 'hits', 'earned_runs', 'home_runs', 'walks'],
  },
  hockey: {
    skaters: ['points', 'goals', 'assists', 'plus_minus', 'shots_on_goal', 'shooting_pct', 'power_play_goals', 'power_play_assists', 'game_winning_goals', 'penalty_minutes', 'faceoffs_won', 'faceoff_pct', 'faceoffs_lost', 'time_on_ice_per_game', 'time_on_ice', 'shifts', 'shootout_goals', 'shootout_attempts', 'shootout_pct'],
    goalies: ['wins', 'losses', 'overtime_losses', 'save_pct', 'goals_against_average', 'shutouts', 'saves', 'shots_against', 'goals_against', 'time_on_ice', 'shootout_saves', 'shootout_shots_against', 'shootout_save_pct'],
  },
  soccer: {
    soccer: [
      'total_goals', 'goal_assists', 'total_shots', 'shots_on_target', 'minutes', 'appearances', 'starts', 'yellow_cards', 'red_cards',
      'saves', 'clean_sheet', 'goals_conceded', 'penalty_kick_goals', 'free_kick_goals', 'headed_goals', 'big_chance_created', 'shot_assists',
      'total_passes', 'accurate_passes', 'pass_pct', 'total_tackles', 'effective_tackles', 'interceptions', 'recoveries', 'duels_won', 'fouls_committed', 'fouls_suffered', 'offsides', 'own_goals',
    ],
  },
};

/** Season stats where a lower value is better, which get_leaders ranks from the lowest. */
export const LOW_IS_BETTER = new Set(['era', 'whip', 'goals_against_average']);
