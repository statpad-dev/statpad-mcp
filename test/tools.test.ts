import type { Play, PlayGroup } from '@statpad/sdk';
import { afterEach, describe, expect, it } from 'vitest';

import { MAX_TOKENS, TARGET_TOKENS } from '../src/output.js';
import { connect, type Harness, type HarnessOptions } from './helpers/harness.js';
import { EPL_GAME, fixture, json, MLB_GAME, NBA_GAME, NCAAF_GAME, NFL_GAME, NHL_GAME } from './helpers/stub.js';

let h: Harness | undefined;
async function open(options: HarnessOptions = {}): Promise<Harness> {
  h = await connect(options);
  return h;
}
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('list_leagues', () => {
  it('lists the leagues the key can read, in one request', async () => {
    const result = await (await open()).call('list_leagues');
    expect(result.isError).toBe(false);
    expect(result.json).toEqual({
      leagues: [
        { alias: 'epl', name: 'English Premier League', sport: 'soccer', level: 'pro' },
        { alias: 'ncaaf', name: 'NCAA Division I FBS Football', sport: 'football', level: 'college' },
        { alias: 'nfl', name: 'National Football League', sport: 'football', level: 'pro' },
      ],
    });
    expect(result.structured).toEqual(result.json);
    expect(result.requests).toHaveLength(1);
    expect(new URL(result.requests[0]!.url).pathname).toBe('/v1/leagues');
  });
});

describe('find_teams', () => {
  it('finds a team by nickname and returns its id', async () => {
    const result = await (await open()).call('find_teams', { league: 'nfl', query: 'vikings' });
    expect(result.json).toEqual({
      league: 'nfl',
      query: 'vikings',
      count: 1,
      teams: [{ id: '01a1cca4-3e02-7ee2-8538-b59f1670159f', alias: 'MIN', market: 'Minnesota', name: 'Vikings' }],
    });
    expect(new URL(result.requests[0]!.url).searchParams.get('limit')).toBe('500');
  });

  it('matches market and name together, and abbreviations', async () => {
    const harness = await open();
    expect((await harness.call('find_teams', { league: 'nfl', query: 'Buffalo Bills' })).json.teams[0].alias).toBe('BUF');
    expect((await harness.call('find_teams', { league: 'nfl', query: 'jax' })).json.teams[0].name).toBe('Jaguars');
  });

  it('ignores accents', async () => {
    const teams = fixture<{ teams: Record<string, unknown>[] }>('openapi/listGames.json').teams;
    const atletico = { ...teams[0], id: '01a1b987-0000-7000-8000-000000000001', market: 'Atlético Madrid', name: 'Atlético Madrid', alias: 'ATM' };
    const result = await (await open({ teams: { epl: [atletico as never] } })).call('find_teams', { league: 'epl', query: 'atletico' });
    expect(result.json.teams.map((team: { alias: string }) => team.alias)).toEqual(['ATM']);
  });

  it('lists every team without a query', async () => {
    const result = await (await open()).call('find_teams', { league: 'nfl' });
    expect(result.json.teams.map((team: { alias: string }) => team.alias)).toEqual(['BAL', 'BUF', 'JAX', 'MIN']);
  });

  it('says when nothing matched', async () => {
    const result = await (await open()).call('find_teams', { league: 'nfl', query: 'packers' });
    expect(result.json).toMatchObject({ count: 0, teams: [], hint: expect.stringContaining('No team matched') });
  });

  it('rejects a call without league, so one call cannot fan out across leagues', async () => {
    const result = await (await open()).call('find_teams', { query: 'bills' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('league');
    expect(result.requests).toHaveLength(0);
  });
});

describe('get_game', () => {
  it('returns a final game with teams, venue and seq, and leaves out empty period scores', async () => {
    const result = await (await open()).call('get_game', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json).toEqual({
      league: 'nfl',
      game_id: NFL_GAME,
      status: 'complete',
      scheduled_at: '2026-11-10T01:15:00Z',
      game_type: 'regular',
      neutral_site: false,
      away: { id: '01a1cca4-3e05-7c90-a80f-05893446d191', alias: 'BUF', name: 'Buffalo Bills' },
      home: { id: '01a1cca4-3e02-7ee2-8538-b59f1670159f', alias: 'MIN', name: 'Minnesota Vikings' },
      away_score: 23,
      home_score: 6,
      venue: { name: 'U.S. Bank Stadium', city: 'Minneapolis', state: 'MN' },
      live_state: { period: 4, away_score: 23, home_score: 6, updated_at: '2026-11-11T22:04:59.440361Z' },
      seq: 1260,
    });
    expect(result.text).not.toContain('null');
  });

  it('says how to show the game and whether it has started, once the API sends both', async () => {
    const detail = fixture<{ game: object }>('nfl-bills-at-vikings/game.json');
    detail.game = { ...detail.game, status: 'postponed', phase: 'off', started: true };
    const override = (url: URL) => (url.pathname === `/v1/nfl/games/${NFL_GAME}` ? json(detail) : undefined);
    const result = await (await open({ override })).call('get_game', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json).toMatchObject({ status: 'postponed', phase: 'off', started: true });
  });

  it('returns the live football situation with possession by name', async () => {
    const result = await (await open({ live: true })).call('get_game', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json.status).toBe('inprogress');
    expect(result.json.live_state).toEqual({
      period: 4,
      clock: '7:02',
      possession: 'Buffalo Bills',
      away_score: 13,
      home_score: 6,
      football: { away_timeouts: 3, down: 1, home_timeouts: 2, yardline: 95, yards_to_go: 5 },
      updated_at: '2026-11-11T22:04:49.456212Z',
    });
    expect(result.json.seq).toBe(1087);
  });

  it('returns the weather forecast without the fields it leaves out', async () => {
    const detail = fixture<{ game: Record<string, unknown> }>('nfl-bills-at-vikings/game.json');
    detail.game.weather = {
      source: 'nws',
      kind: 'forecast',
      forecast_for: '2026-11-10T01:00:00Z',
      issued_at: '2026-11-09T21:14:00Z',
      temperature_f: 44,
      temperature_c: 6.7,
      wind_speed_mph: 12,
      wind_speed_kph: 19,
      wind_direction: 'SW',
      wind_direction_degrees: 225,
      precipitation_chance: null,
      relative_humidity: 65,
      conditions: 'Chance Rain Showers',
    };
    const result = await (
      await open({ override: (url) => (url.pathname.endsWith(`/games/${NFL_GAME}`) ? json(detail) : undefined) })
    ).call('get_game', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json.weather).toEqual({
      conditions: 'Chance Rain Showers',
      temperature_f: 44,
      temperature_c: 6.7,
      wind_speed_mph: 12,
      wind_direction: 'SW',
      relative_humidity: 65,
      forecast_for: '2026-11-10T01:00:00Z',
      issued_at: '2026-11-09T21:14:00Z',
    });
  });

  it('keeps period scores when Statpad fills them', async () => {
    const result = await (await open()).call('get_game', { league: 'ncaaf', game_id: NCAAF_GAME });
    expect(result.json.period_scores).toHaveLength(8);
    expect(result.json.period_scores[0]).toEqual({ team: 'Colorado State Rams', period: 1, period_type: 'regular', points: 7 });
  });

  it('returns the soccer situation', async () => {
    const result = await (await open()).call('get_game', { league: 'epl', game_id: EPL_GAME });
    expect(result.json.home.name).toBe('Manchester United');
    expect(result.json.live_state.soccer).toEqual({ away_formation: '4-2-3-1', away_red_cards: 0, home_formation: '4-2-3-1', home_red_cards: 0 });
  });

  it('returns a final basketball game', async () => {
    const result = await (await open()).call('get_game', { league: 'nba', game_id: NBA_GAME });
    expect(result.json).toEqual({
      league: 'nba',
      game_id: NBA_GAME,
      status: 'complete',
      scheduled_at: '2026-11-11T00:30:00Z',
      game_type: 'regular',
      neutral_site: false,
      away: { id: '01a1cc95-20d3-7c01-a80a-f8f46bc07c05', alias: 'MIL', name: 'Milwaukee Bucks' },
      home: { id: '01a1cc95-20cf-781b-9abc-76b0ebebebb8', alias: 'NY', name: 'New York Knicks' },
      away_score: 85,
      home_score: 117,
      venue: { name: 'Madison Square Garden', city: 'New York', state: 'NY' },
      live_state: { period: 4, away_score: 85, home_score: 117, updated_at: '2026-11-11T21:48:07.746921Z' },
      seq: 511,
    });
  });

  it('leaves out a hockey situation with nothing in it', async () => {
    const result = await (await open()).call('get_game', { league: 'nhl', game_id: NHL_GAME });
    expect(result.json).toMatchObject({ status: 'complete', away: { alias: 'FLA' }, home: { alias: 'WSH' }, away_score: 3, home_score: 4 });
    expect(result.json.live_state).not.toHaveProperty('hockey');
  });

  it('returns the hockey shootout score', async () => {
    const detail = fixture<{ live_state: Record<string, unknown> }>('nhl-panthers-at-capitals/game.json');
    detail.live_state = { ...detail.live_state, period: 5, hockey: { home_shootout: 1, away_shootout: 2 } };
    const result = await (
      await open({ override: (url) => (url.pathname.endsWith(`/games/${NHL_GAME}`) ? json(detail) : undefined) })
    ).call('get_game', { league: 'nhl', game_id: NHL_GAME });
    expect(result.json.live_state.hockey).toEqual({ home_shootout: 1, away_shootout: 2 });
  });

  it('returns a final baseball game with the inning half and no clock, in one request', async () => {
    const result = await (await open()).call('get_game', { league: 'mlb', game_id: MLB_GAME });
    expect(result.json).toMatchObject({
      status: 'complete',
      title: 'World Series - Game 5',
      started_at: '2026-10-29T00:08:58Z',
      ended_at: '2026-10-29T03:13:13Z',
      away: { alias: 'MIL', name: 'Milwaukee Brewers' },
      home: { alias: 'TB' },
      away_score: 4,
      home_score: 1,
    });
    expect(result.json.live_state).toEqual({
      period: 9,
      period_half: 'bottom',
      away_score: 4,
      home_score: 1,
      baseball: { balls: 0, strikes: 0, outs: 3 },
      updated_at: '2026-12-01T20:44:42.833906Z',
    });
    expect(result.requests).toHaveLength(1);
  });

  it('names the runners on base from the game roster', async () => {
    const detail = fixture<{ live_state: Record<string, unknown> }>('mlb-brewers-at-rays/game.json');
    detail.live_state = {
      ...detail.live_state,
      baseball: { balls: 2, strikes: 1, outs: 1, on_first: '01a2335a-41d3-7c70-b437-60f7ca5fb85a', on_second: null, on_third: '01a2335a-41d3-7c79-8b1c-e510fd098c2f' },
    };
    const result = await (
      await open({ override: (url) => (url.pathname.endsWith(`/games/${MLB_GAME}`) ? json(detail) : undefined) })
    ).call('get_game', { league: 'mlb', game_id: MLB_GAME });
    expect(result.json.live_state.baseball).toEqual({ balls: 2, strikes: 1, outs: 1, on_first: 'Jackson Chourio', on_third: 'Christian Yelich' });
    expect(result.requests).toHaveLength(2);
    expect(new URL(result.requests[1]!.url).pathname).toBe(`/v1/mlb/games/${MLB_GAME}/roster`);
  });
});

describe('get_box_score', () => {
  it('summarizes the 68-player game within the default budget, and says how to see the rest', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME });
    expect(result.isError).toBe(false);
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.truncated).toBe(true);
    expect(result.json.hint).toContain('Filter by team, player or category');
    expect(result.json.lines).toBe(92);
    expect(Object.keys(result.json.categories).slice(0, 3)).toEqual(['passing', 'rushing', 'receiving']);
    expect(result.json.categories.passing[0]).toMatchObject({ player: 'Josh Allen', team: 'BUF', stats: { yards: 234, touchdowns: 1 } });
    expect(result.requests).toHaveLength(3);
  });

  it('filters by team abbreviation and category', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'buf', category: 'receiving' });
    const lines = result.json.categories.receiving as { team: string }[];
    expect(Object.keys(result.json.categories)).toEqual(['receiving']);
    expect(lines.length).toBe(result.json.lines);
    expect(lines.every((line) => line.team === 'BUF')).toBe(true);
    expect(result.json.truncated).toBeUndefined();
  });

  it('keeps a team filter within the hard cap', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'MIN' });
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
  });

  it('finds a player by part of the name, ignoring accents', async () => {
    const result = await (await open()).call('get_box_score', { league: 'epl', game_id: EPL_GAME, player: 'lindelof' });
    expect(result.json.lines).toBe(1);
    expect(result.json.categories.soccer[0]).toMatchObject({ player: 'Victor Lindelöf', team: 'AVL', position: 'CD-R' });
  });

  it('says which teams are in the game when the team filter matches neither', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'KC' });
    expect(result.isError).toBe(true);
    expect(result.json.message).toContain('BUF');
    expect(result.json.message).toContain('MIN');
  });

  it('ranks basketball lines by points, not by the sum of every stat', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nba', game_id: NBA_GAME });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.requests).toHaveLength(3);
    expect(result.json).toMatchObject({ lines: 27, truncated: true });
    expect(Object.keys(result.json.categories)).toEqual(['basketball']);
    const lines = result.json.categories.basketball as { player: string; team: string; stats: { points: number } }[];
    expect(lines.slice(0, 3).map(({ player, team, stats }) => [player, team, stats.points])).toEqual([
      ['Jalen Brunson', 'NY', 23],
      ['Karl-Anthony Towns', 'NY', 21],
      ['OG Anunoby', 'NY', 19],
    ]);
    const points = lines.map((line) => line.stats.points);
    expect(points).toEqual([...points].sort((a, b) => b - a));
  });

  it('ranks hockey skaters by goals and goalies by saves', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nhl', game_id: NHL_GAME });
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(Object.keys(result.json.categories)).toEqual(['skaters', 'goalies']);
    const skaters = result.json.categories.skaters as { stats: { goals: number; assists: number } }[];
    expect(skaters[0]).toMatchObject({ stats: { goals: 2, assists: 0, shots_on_goal: 7 } });
    const goals = skaters.map((line) => line.stats.goals);
    expect(goals).toEqual([...goals].sort((a, b) => b - a));
    const goalies = result.json.categories.goalies as { stats: { saves: number } }[];
    expect(goalies.map((line) => line.stats.saves)).toEqual([27, 26]);
  });

  it('ranks baseball hitters by hits and pitchers by outs pitched', async () => {
    const result = await (await open()).call('get_box_score', { league: 'mlb', game_id: MLB_GAME });
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(result.requests).toHaveLength(3);
    expect(Object.keys(result.json.categories)).toEqual(['batting', 'pitching']);
    expect(result.json.categories.batting[0]).toMatchObject({ player: 'Cooper Pratt', team: 'MIL', stats: { hits: 2, rbi: 2 } });
    const pitching = result.json.categories.pitching as { player: string; team: string; position?: string; stats: { outs_pitched: number } }[];
    expect(pitching[0]).toMatchObject({ player: 'Jacob Misiorowski', team: 'MIL', stats: { outs_pitched: 17, strikeouts: expect.any(Number) } });
    expect(pitching[0]).not.toHaveProperty('jersey');
    const outs = pitching.map((line) => line.stats.outs_pitched);
    expect(outs).toEqual([...outs].sort((a, b) => b - a));
  });

  it('breaks basketball ties by rebounds, then assists', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nba', game_id: NBA_GAME, category: 'basketball' });
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    const lines = result.json.categories.basketball as { player: string; stats: { points: number } }[];
    expect(lines).toHaveLength(27);
    expect(lines.filter((line) => line.stats.points === 8).map((line) => line.player)).toEqual(['Kel\'el Ware', 'Ousmane Dieng', 'Pacome Dadiet', 'Miles McBride']);
  });

  it("puts a basketball team's top scorer first", async () => {
    const result = await (await open()).call('get_box_score', { league: 'nba', game_id: NBA_GAME, team: 'mil' });
    const lines = result.json.categories.basketball as { player: string; team: string; stats: { points: number } }[];
    expect(result.json.lines).toBe(13);
    expect(lines).toHaveLength(13);
    expect(lines.every((line) => line.team === 'MIL')).toBe(true);
    expect(lines[0]).toMatchObject({ player: 'Jaime Jaquez Jr.', stats: { points: 16, rebounds: 5, assists: 3 } });
    expect(result.json.truncated).toBeUndefined();
  });

  it('lists the categories when a category filter matches nothing', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME, category: 'soccer' });
    expect(result.json.lines).toBe(0);
    expect(result.json.note).toContain('passing');
  });
});

describe('get_plays', () => {
  it('returns the last 10 plays of the 187-play game by default', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json).toMatchObject({ mode: 'recent', total_plays: 187, count: 187, seq: 1260 });
    expect(result.json.plays).toHaveLength(10);
    expect(result.json.plays.at(-1)).toEqual({ period: 4, clock: '0:00', team: 'Buffalo Bills', type: 'other', description: 'END GAME', away_score: 23, home_score: 6 });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.requests).toHaveLength(2);
    expect(new URL(result.requests.find((r) => r.url.includes('/plays'))!.url).searchParams.get('limit')).toBe('1000');
  });

  it('keeps 50 plays within the hard cap', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME, limit: 50 });
    expect(result.json.plays).toHaveLength(50);
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
  });

  it('returns only scoring plays', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME, mode: 'scoring' });
    expect(result.json.count).toBe(7);
    expect(result.json.plays.map((play: { points: number }) => play.points)).toEqual([3, 3, 7, 3, 3, 7, 3]);
    expect(result.json.plays.at(-1)).toMatchObject({ away_score: 23, home_score: 6 });
    expect(result.json.plays.some((play: { scoring_team?: string }) => play.scoring_team !== undefined)).toBe(false);
  });

  it('names the scoring team when the points went to the team without the ball', async () => {
    const plays = fixture<{ data: Play[] }>('nfl-bills-at-vikings/plays.json').data;
    const at = plays.findIndex((play) => play.is_scoring);
    const pickSix = plays[at]!;
    plays[at] = {
      ...pickSix,
      type: 'pass',
      points: 7,
      description: 'J.Allen pass short left intended for K.Shakir INTERCEPTED by B.Murphy at BUF 28. B.Murphy for 28 yards, TOUCHDOWN. W.Reichard extra point is GOOD.',
      football: { ...pickSix.football!, is_turnover: true, scoring_team_id: '01a1cca4-3e02-7ee2-8538-b59f1670159f' },
    } as Play;
    const result = await (await open({ plays })).call('get_plays', { league: 'nfl', game_id: NFL_GAME, mode: 'scoring' });
    expect(result.json.plays[0]).toMatchObject({ team: 'Buffalo Bills', scoring_team: 'Minnesota Vikings', points: 7 });
    expect(result.json.plays.slice(1).every((play: { scoring_team?: string }) => play.scoring_team === undefined)).toBe(true);
  });

  it('formats soccer minutes with stoppage time', async () => {
    const result = await (await open()).call('get_plays', { league: 'epl', game_id: EPL_GAME, mode: 'scoring' });
    expect(result.json.count).toBe(8);
    expect(result.json.plays.at(-1)).toMatchObject({ clock: "90+6'", team: 'Manchester United', away_score: 4, home_score: 4 });
  });

  it('returns drives with result, team, yards, points and duration', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME, mode: 'drives' });
    expect(result.json.count).toBe(25);
    expect(result.json.drives[0]).toEqual({
      kind: 'drive',
      period: 1,
      team: 'Buffalo Bills',
      result: 'Punt',
      plays: 3,
      yards: -11,
      first_downs: 0,
      points: 0,
      duration: '1:57',
      start_clock: '15:00',
      start_yardline: 64,
      end_yardline: 53,
    });
    expect(result.json.seq).toBe(1260);
  });

  it('explains that soccer has no drives', async () => {
    const result = await (await open()).call('get_plays', { league: 'epl', game_id: EPL_GAME, mode: 'drives' });
    expect(result.json.drives).toEqual([]);
    expect(result.json.note).toContain('Soccer');
  });

  it('explains that football drives can still arrive before the first one', async () => {
    const empty = (url: URL) => (url.pathname.endsWith('/play-groups') ? json({ data: [], next_cursor: null, seq: 1087 }) : undefined);
    const result = await (await open({ live: true, override: empty })).call('get_plays', { league: 'nfl', game_id: NFL_GAME, mode: 'drives' });
    expect(result.json.drives).toEqual([]);
    expect(result.json.note).toContain('no drives yet');
  });

  it('returns the last plays of a basketball game', async () => {
    const result = await (await open()).call('get_plays', { league: 'nba', game_id: NBA_GAME });
    expect(result.json).toMatchObject({ mode: 'recent', total_plays: 454, count: 454, away_score: 85, home_score: 117, seq: 511 });
    expect(result.json.plays).toHaveLength(10);
    expect(result.json.plays.at(-1)).toEqual({ period: 4, clock: '0:00', type: 'game_end', description: 'End of Game', away_score: 85, home_score: 117 });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.requests).toHaveLength(2);
  });

  it('says what a football snap was, and keeps 50 plays that all do within the hard cap', async () => {
    const plays = fixture<{ data: Play[] }>('nfl-bills-at-vikings/plays.json').data;
    const pass = { pass_result: 'complete', pass_depth: 'short', pass_direction: 'middle', air_yards: -3, rush_direction: null, rush_gap: null, snap_alignment: 'shotgun' };
    const run = { pass_result: null, pass_depth: null, pass_direction: null, air_yards: null, rush_direction: 'left', rush_gap: 'guard', snap_alignment: null };
    const withAction = plays.map((play, index) => ({ ...play, football: { ...play.football!, ...(index === plays.length - 1 ? run : pass) } }) as Play);
    const result = await (await open({ plays: withAction })).call('get_plays', { league: 'nfl', game_id: NFL_GAME, limit: 50 });
    expect(result.json.plays).toHaveLength(50);
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(result.json.plays.at(-2)).toMatchObject({ pass_result: 'complete', pass_depth: 'short', pass_direction: 'middle', air_yards: -3, snap_alignment: 'shotgun' });
    const last = result.json.plays.at(-1);
    expect(last).toMatchObject({ rush_direction: 'left', rush_gap: 'guard' });
    for (const field of ['pass_result', 'pass_depth', 'pass_direction', 'air_yards', 'snap_alignment']) expect(last).not.toHaveProperty(field);
  });

  it('says what kind of foul, turnover and review a basketball play was', async () => {
    const plays = fixture<{ data: Play[] }>('nba-bucks-at-knicks/plays.json').data;
    const details = [
      { foul_type: 'shooting', turnover_type: null, review_result: null },
      { foul_type: null, turnover_type: 'lost_ball', review_result: null },
      { foul_type: null, turnover_type: null, review_result: 'overturned' },
    ];
    const first = plays.length - details.length;
    const withDetails = plays.map((play, index) => ({ ...play, basketball: { ...play.basketball!, ...details[index - first] } }) as Play);
    const result = await (await open({ plays: withDetails })).call('get_plays', { league: 'nba', game_id: NBA_GAME, limit: 3 });
    const [foul, turnover, review] = result.json.plays;
    expect(foul).toMatchObject({ foul_type: 'shooting' });
    expect(turnover).toMatchObject({ turnover_type: 'lost_ball' });
    expect(review).toMatchObject({ review_result: 'overturned' });
    for (const field of ['turnover_type', 'review_result']) expect(foul).not.toHaveProperty(field);
  });

  it('says what a hockey penalty was for, why play stopped and where a shot missed', async () => {
    const plays = fixture<{ data: Play[] }>('nhl-panthers-at-capitals/plays.json').data;
    const details = [
      { penalty_infraction: 'hooking', stoppage_reason: null, miss_type: null },
      { penalty_infraction: null, stoppage_reason: 'icing', miss_type: null },
      { penalty_infraction: null, stoppage_reason: null, miss_type: 'crossbar' },
    ];
    const first = plays.length - details.length;
    const withDetails = plays.map((play, index) => ({ ...play, hockey: { ...play.hockey!, ...details[index - first] } }) as Play);
    const result = await (await open({ plays: withDetails })).call('get_plays', { league: 'nhl', game_id: NHL_GAME, limit: 3 });
    const [penalty, stoppage, miss] = result.json.plays;
    expect(penalty).toMatchObject({ penalty_infraction: 'hooking' });
    expect(stoppage).toMatchObject({ stoppage_reason: 'icing' });
    expect(miss).toMatchObject({ miss_type: 'crossbar' });
    for (const field of ['stoppage_reason', 'miss_type']) expect(penalty).not.toHaveProperty(field);
  });

  it('says what a soccer video review decided', async () => {
    const plays = fixture<{ data: Play[] }>('epl-man-utd-aston-villa/plays.json').data;
    const last = plays.length - 1;
    const withReview = plays.map((play, index) => (index === last ? { ...play, type: 'var_decision', soccer: { ...play.soccer!, review_result: 'overturned', review_decision: 'no_goal' } } : play) as Play);
    const result = await (await open({ plays: withReview })).call('get_plays', { league: 'epl', game_id: EPL_GAME, limit: 2 });
    expect(result.json.plays.at(-1)).toMatchObject({ review_result: 'overturned', review_decision: 'no_goal' });
    expect(result.json.plays[0]).not.toHaveProperty('review_result');
  });

  it('says where a baseball hit went', async () => {
    const groups = fixture<{ data: PlayGroup[] }>('mlb-brewers-at-rays/play-groups.json');
    const last = groups.data.length - 1;
    const said = { hit_location: 'right_field', home_run_distance: 364, multi_out_play: null };
    const data = groups.data.map((group, index) => (index === last ? { ...group, baseball: { ...group.baseball!, ...said } } : group));
    const override = (url: URL) => (url.pathname.endsWith('/play-groups') ? json({ ...groups, data }) : undefined);
    const atBats = await (await open({ override })).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'drives', limit: 2 });
    expect(atBats.json.drives.at(-1)).toMatchObject({ hit_location: 'right_field', home_run_distance: 364 });
    expect(atBats.json.drives.at(-1)).not.toHaveProperty('multi_out_play');
    expect(atBats.json.drives[0]).not.toHaveProperty('hit_location');

    const plays = fixture<{ data: Play[] }>('mlb-brewers-at-rays/plays.json').data;
    const pitch = plays.map((play) => play.type).lastIndexOf('pitch');
    const hit = plays.slice(0, pitch + 1).map((play, index) => (index === pitch ? { ...play, baseball: { ...play.baseball!, pitch: { ...play.baseball!.pitch!, field_x: -120, field_y: 85 } } } : play) as Play);
    const result = await (await open({ plays: hit })).call('get_plays', { league: 'mlb', game_id: MLB_GAME, limit: 2 });
    expect(result.json.plays.at(-1)).toMatchObject({ field_x: -120, field_y: 85 });
    expect(result.json.plays[0]).not.toHaveProperty('field_x');
  });

  it('marks a team heave and shows tenths in the last minute of a basketball period', async () => {
    const plays = fixture<{ data: Play[] }>('nba-bucks-at-knicks/plays.json').data;
    const last = plays.length - 1;
    const at = (index: number, clock: number, extra: object) => {
      plays[index] = { ...plays[index]!, clock_seconds: clock, basketball: { ...plays[index]!.basketball!, ...extra } } as Play;
    };
    at(last - 3, 47, { is_team_heave: false, clock_seconds_exact: 46.4 });
    at(last - 2, 6, { is_team_heave: null, clock_seconds_exact: 5 });
    at(last - 1, 1, { is_team_heave: true, clock_seconds_exact: 0.2 });
    at(last, 0, { is_team_heave: null, clock_seconds_exact: null });
    const result = await (await open({ plays })).call('get_plays', { league: 'nba', game_id: NBA_GAME, limit: 4 });
    expect(result.json.plays.map((play: { clock: string }) => play.clock)).toEqual(['0:46.4', '0:05.0', '0:00.2', '0:00']);
    expect(result.json.plays.map((play: { team_heave?: boolean }) => play.team_heave)).toEqual([undefined, undefined, true, undefined]);
  });

  it('returns the scoring plays of a basketball game, trimmed to fit', async () => {
    const result = await (await open()).call('get_plays', { league: 'nba', game_id: NBA_GAME, mode: 'scoring' });
    expect(result.json.count).toBe(99);
    expect(result.json.truncated).toBe(true);
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.plays.every((play: { points?: number }) => (play.points ?? 0) > 0)).toBe(true);
    expect(result.json.plays.at(-1)).toMatchObject({
      period: 4,
      clock: '1:15',
      team: 'New York Knicks',
      description: 'Dalton Knecht makes 23-foot three point jumper (Mohamed Diawara assists)',
      points: 3,
      away_score: 85,
      home_score: 117,
    });
  });

  it('returns baseball scoring plays with the half of the inning', async () => {
    const result = await (await open()).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'scoring' });
    expect(result.json).toMatchObject({ total_plays: 445, count: 5 });
    expect(result.json.plays[0]).toEqual({
      period: 2,
      period_half: 'top',
      team: 'Milwaukee Brewers',
      type: 'at_bat_result',
      description: 'Pratt singled to center, Turang scored, Pratt thrown out at second, Frelick to third.',
      away_score: 1,
      home_score: 0,
      points: 1,
    });
    expect(result.json.plays.at(-1)).toMatchObject({ period: 9, period_half: 'bottom', away_score: 4, home_score: 1 });
  });

  it('reads every at-bat of a game with limit 150, with the batter, pitcher, result and runs batted in', async () => {
    const result = await (await open()).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'drives', limit: 150 });
    expect(result.requests).toHaveLength(3);
    expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(result.json).toMatchObject({ count: 70 });
    expect(result.json.truncated).toBeUndefined();
    const atBats = result.json.drives as { kind: string; result?: string; batter?: string }[];
    expect(atBats).toHaveLength(70);
    expect(atBats.filter((atBat) => atBat.result === 'Double')).toHaveLength(4);
    expect(atBats.find((atBat) => atBat.batter === 'Cooper Pratt' && atBat.result === 'Single')).toEqual({
      kind: 'at_bat',
      period: 2,
      period_half: 'top',
      team: 'Milwaukee Brewers',
      result: 'Single',
      batter: 'Cooper Pratt',
      pitcher: 'Drew Rasmussen',
      rbi: 1,
      outs: 2,
    });
    expect(atBats.at(-1)).toEqual({
      kind: 'at_bat',
      period: 9,
      period_half: 'bottom',
      team: 'Tampa Bay Rays',
      result: 'Ground Out',
      batter: 'Richie Palacios',
      pitcher: 'Trevor Megill',
      rbi: 0,
      outs: 3,
    });
  });

  it('takes a limit over 50 only in mode drives', async () => {
    const result = await (await open()).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'scoring', limit: 150 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('limit');
  });

  it('trims the 70 at-bats to the latest that fit the default budget, and says so in at-bats', async () => {
    const result = await (await open()).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'drives' });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.truncated).toBe(true);
    expect(result.json.hint).toBe(`Showing the last ${result.json.drives.length} of 70 at-bats. Pass limit, up to 150, to read them all.`);
    expect(result.json.drives.at(-1)).toMatchObject({ period: 9, period_half: 'bottom', outs: 3 });
  });

  it('explains that a finished baseball game without at-bats has none', async () => {
    const empty = (url: URL) => (url.pathname.endsWith('/play-groups') ? json({ data: [], next_cursor: null, seq: 579 }) : undefined);
    const result = await (await open({ override: empty })).call('get_plays', { league: 'mlb', game_id: MLB_GAME, mode: 'drives' });
    expect(result.json.drives).toEqual([]);
    expect(result.json.note).toContain('no at-bats for this game');
  });

  it('explains that basketball has no drives', async () => {
    const result = await (await open()).call('get_plays', { league: 'nba', game_id: NBA_GAME, mode: 'drives' });
    expect(result.json.drives).toEqual([]);
    expect(result.json.note).toContain('Basketball has no drives');
    expect(result.json.note).toContain('recent or scoring');
    expect(result.json.note).not.toContain('yet');
  });

  it('pages a long game, and says when the budget cannot reach the latest plays', async () => {
    const base = fixture<{ data: Play[] }>('nfl-bills-at-vikings/plays.json').data[0]!;
    const plays = Array.from({ length: 2_500 }, (_, i) => ({ ...base, id: `p${i}`, description: `play ${i}` }));
    const result = await (await open({ plays })).call('get_plays', { league: 'nfl', game_id: NFL_GAME });
    expect(result.requests).toHaveLength(3);
    expect(result.json.total_plays).toBe(2_000);
    expect(result.json.plays.at(-1).description).toBe('play 1999');
    expect(result.json.truncated).toBe(true);
    expect(result.json.note).toContain('not the latest plays');
  });

  it('reads two pages when a game has more than 1,000 plays', async () => {
    const base = fixture<{ data: Play[] }>('nfl-bills-at-vikings/plays.json').data[0]!;
    const plays = Array.from({ length: 1_500 }, (_, i) => ({ ...base, id: `p${i}`, description: `play ${i}` }));
    const result = await (await open({ plays })).call('get_plays', { league: 'nfl', game_id: NFL_GAME });
    expect(result.requests).toHaveLength(3);
    expect(result.json.plays.at(-1).description).toBe('play 1499');
    expect(result.json.note).toBeUndefined();
  });
});

describe('get_plays after_seq', () => {
  it('returns the play changes since a seq and the seq to continue from', async () => {
    const harness = await open();
    const first = await harness.call('get_plays', { league: 'nfl', game_id: NFL_GAME, after_seq: 1200 });
    expect(first.json).toMatchObject({ after_seq: 1200, head_seq: 1260, caught_up: false });
    expect(first.json.plays).toHaveLength(10);
    expect(first.json.plays[0]).toMatchObject({ op: 'upsert', period: 4, team: 'Minnesota Vikings' });
    expect(first.json.seq).toBeGreaterThan(1200);
    expect(first.json.hint).toContain(`after_seq ${first.json.seq}`);

    const second = await harness.call('get_plays', { league: 'nfl', game_id: NFL_GAME, after_seq: first.json.seq, limit: 50 });
    expect(second.json.caught_up).toBe(true);
    expect(second.json.seq).toBe(1260);
    const firstIds = new Set(first.json.plays.map((play: { id: string }) => play.id));
    expect(second.json.plays.some((play: { id: string }) => firstIds.has(play.id))).toBe(false);
    expect(second.json.live_state.updated_at).toBeDefined();
  });

  it('returns nothing new when already caught up', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME, after_seq: 1260 });
    expect(result.json).toMatchObject({ caught_up: true, plays: [], seq: 1260 });
  });

  it('keeps the catch-up from seq 0 within the budget and never skips a play', async () => {
    const harness = await open();
    let seq = 0;
    const seen: string[] = [];
    for (let page = 0; page < 200; page++) {
      const result = await harness.call('get_plays', { league: 'nfl', game_id: NFL_GAME, after_seq: seq, limit: 50 });
      expect(result.tokens).toBeLessThanOrEqual(MAX_TOKENS);
      seen.push(...result.json.plays.map((play: { id: string }) => play.id));
      seq = result.json.seq;
      if (result.json.caught_up) break;
    }
    expect(seq).toBe(1260);
    expect(seen).toHaveLength(270);
  });

  it('falls back to a fresh game read on resync_required', async () => {
    const result = await (await open({ minSeq: 500 })).call('get_plays', { league: 'nfl', game_id: NFL_GAME, after_seq: 40 });
    expect(result.isError).toBe(false);
    expect(result.json).toMatchObject({ resync_required: true, after_seq: 40, seq: 1260, plays: [] });
    expect(result.json.note).toContain('500');
    expect(result.json.note).toContain('Resync');
    expect(result.requests).toHaveLength(2);
  });

  it('rejects after_seq with drives', async () => {
    const result = await (await open()).call('get_plays', { league: 'nfl', game_id: NFL_GAME, mode: 'drives', after_seq: 10 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('after_seq');
  });
});
