import { afterEach, describe, expect, it } from 'vitest';

import { LEAGUES } from '../src/coverage.js';
import { MAX_TOKENS, TARGET_TOKENS } from '../src/output.js';
import { forgetTeams } from '../src/tools/lookup.js';
import { connect, type Harness, type HarnessOptions } from './helpers/harness.js';
import { ARSENAL, BILLS, EPL_GAME, fixture, json, NBA_GAME, NFL_GAME, problem } from './helpers/stub.js';

const now = new Date('2026-12-26T17:00:00Z');
const ALLEN = '01a1c389-78ea-7b5e-82da-f419f9b32731';

let h: Harness | undefined;
async function open(options: HarnessOptions = {}): Promise<Harness> {
  h = await connect({ now, ...options });
  return h;
}
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const paths = (requests: Request[]) => requests.map((request) => new URL(request.url).pathname);
const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

describe('get_standings', () => {
  it('groups the NFL by conference, with rank, record and games behind', async () => {
    const result = await (await open()).call('get_standings', { league: 'nfl' });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json).toMatchObject({ league: 'nfl', season: 2026 });
    expect(result.json.groups.map((group: { teams: unknown[] }) => group.teams.length)).toEqual([16, 16]);
    expect(result.json.groups[0].teams[0]).toEqual({
      rank: 1, team: 'Bills', alias: 'BUF', division: 'AFC East', wins: 13, losses: 2, ties: 0, win_percent: 0.867, division_games_behind: 0,
    });
  });

  it('returns NHL points and overtime losses, and a soccer table with draws', async () => {
    const harness = await open();
    expect((await harness.call('get_standings', { league: 'nhl' })).json.groups[0].teams[0]).toMatchObject({ team: 'Hurricanes', points: 57, overtime_losses: 3 });
    const table = (await harness.call('get_standings', { league: 'epl' })).json.groups;
    expect(table).toHaveLength(1);
    expect(table[0].teams).toHaveLength(20);
    expect(table[0].teams[0]).toMatchObject({ rank: 1, team: 'Arsenal', draws: 4, points: 37 });
  });

  it.each([
    ['nfl', { conference: 'AFC', division: 'AFC East' }, 'American Football Conference', 4],
    ['nfl', { conference: 'American Football Conference' }, 'American Football Conference', 16],
    ['nfl', { division: 'nfc-north' }, 'National Football Conference', 4],
    ['nhl', { conference: 'eastern' }, 'Eastern Conference', 16],
    ['nhl', { conference: 'East', division: 'Metropolitan Division' }, 'Eastern Conference', 8],
  ])('narrows %s to %o', async (league, args, name, teams) => {
    const result = await (await open()).call('get_standings', { league, ...args });
    expect(result.json.groups).toHaveLength(1);
    expect(result.json.groups[0].name).toBe(name);
    expect(result.json.groups[0].teams).toHaveLength(teams);
    expect(result.json.note).toBeUndefined();
  });

  it('lists the conferences or divisions when a filter matches none', async () => {
    const harness = await open();
    const conference = await harness.call('get_standings', { league: 'nfl', conference: 'eastern' });
    expect(conference.isError).toBe(true);
    expect(conference.json).toMatchObject({ error: 'invalid_argument', conferences: ['American Football Conference', 'National Football Conference'] });
    const division = await harness.call('get_standings', { league: 'nfl', conference: 'afc', division: 'NFC East' });
    expect(division.isError).toBe(true);
    expect(division.json.divisions.sort()).toEqual(['AFC East', 'AFC North', 'AFC South', 'AFC West']);
  });

  it('returns the whole soccer table when a filter has no use there', async () => {
    const result = await (await open()).call('get_standings', { league: 'epl', conference: 'eastern', division: 'north' });
    expect(result.json.groups[0].teams).toHaveLength(20);
    expect(result.json.note).toContain("aren't split into conferences or divisions");
  });

  describe.each(['Standings are not available for this league.', 'No standings for this one.'])('when the API answers 404 with "%s"', (detail) => {
    it.each(['ncaaf', 'ncaab', 'mlb', 'wnba', 'ligue1', 'ligamx', 'ucl', 'uel', 'nwsl', 'mls'])('says %s has no standings yet', async (league) => {
      const harness = await open({ override: () => problem(404, 'not_found', detail) });
      const result = await harness.call('get_standings', { league, conference: 'eastern' });
      expect(result.isError).toBe(false);
      expect(result.json.groups).toEqual([]);
      expect(result.json.note).toContain(`no ${LEAGUES[league]!.label} standings yet`);
      expect(result.requests).toHaveLength(1);
    });
  });

  it("doesn't take a league the key can't read for one without standings", async () => {
    const result = await (await open()).call('get_standings', { league: 'eredivisie' });
    expect(result.isError).toBe(true);
  });
});

describe('get_standings in the layouts the SDK has no types for', () => {
  const soccerEntry = (n: number) => ({
    team_id: `team-${n}`, alias: `T${n}`, name: `Team ${n} FC`, games_played: 34, wins: 20, draws: 8, losses: 6, points: 68, goals_for: 61, goals_against: 38, goal_difference: 23, rank: n,
  });
  const entry = (conference: string, rank: number, name = `${conference} ${rank}`) => ({
    team_id: `${conference}-${rank}`, alias: `A${rank}`, name, rank, wins: 11, losses: 1, win_percent: 11 / 12, conference_wins: 8, conference_losses: 1,
  });
  const range = (length: number) => Array.from({ length }, (_, i) => i + 1);
  const key = (name: string) => name.toLowerCase().replace(/ conference$/, '').replaceAll(' ', '-');
  const serve = (league: string, body: object, teams?: object[]): HarnessOptions => ({
    override: (url) => {
      if (url.pathname === `/v1/${league}/standings`) return json({ league, year: 2026, updated_at: '2026-12-28T12:00:00Z', conferences: [], ...body });
      if (url.pathname === `/v1/${league}/teams`) return teams ? json({ data: teams, next_cursor: null }) : problem(503, 'unavailable', 'Try later.');
      return undefined;
    },
  });
  const tables = (sizes: Record<string, number>) => Object.entries(sizes).map(([name, teams]) => ({ key: key(name), name, entries: range(teams).map((rank) => entry(name, rank)) }));
  const FBS = {
    'American Conference': 14, 'Atlantic Coast Conference': 17, 'Big 12 Conference': 16, 'Big Ten Conference': 18, 'Conference USA': 10, 'FBS Independents': 2,
    'Mid-American Conference': 13, 'Mountain West Conference': 10, 'Pac-12 Conference': 8, 'Southeastern Conference': 16, 'Sun Belt Conference': 14,
  };

  it('returns a table for each MLS conference, and one by name', async () => {
    const harness = await open(
      serve('mls', { soccer_conferences: ['Eastern Conference', 'Western Conference'].map((name, i) => ({ key: key(name), name, entries: range(15).map((n) => ({ ...soccerEntry(i * 15 + n), rank: n })) })) }),
    );
    const all = await harness.call('get_standings', { league: 'mls' });
    expect(all.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(all.json.groups.map((group: { name: string; teams: unknown[] }) => [group.name, group.teams.length])).toEqual([['Eastern Conference', 15], ['Western Conference', 15]]);
    expect(all.json.groups[0].teams[0]).toEqual({
      rank: 1, team: 'Team 1 FC', alias: 'T1', played: 34, wins: 20, draws: 8, losses: 6, goals_for: 61, goals_against: 38, goal_difference: 23, points: 68,
    });
    const west = await harness.call('get_standings', { league: 'mls', conference: 'West', division: 'north' });
    expect(west.json.groups.map((group: { name: string }) => group.name)).toEqual(['Western Conference']);
    expect(west.json.note).toContain("aren't split into divisions");
  });

  it('names the Liga MX tournament', async () => {
    const result = await (await open(serve('ligamx', { tournament: 'clausura', table: range(18).map(soccerEntry) }))).call('get_standings', { league: 'ligamx' });
    expect(result.json).toMatchObject({ tournament: 'clausura', groups: [{ name: 'Liga MX' }] });
    expect(result.json.groups[0].teams).toHaveLength(18);
  });

  it('returns a 36-team league phase in one result', async () => {
    const result = await (await open(serve('ucl', { table: range(36).map(soccerEntry) }))).call('get_standings', { league: 'ucl' });
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.groups[0].teams).toHaveLength(36);
  });

  it('returns MLB by league and division, without ties', async () => {
    const conferences = [['al', 'American League'], ['nl', 'National League']].map(([short, name]) => ({
      key: short, name,
      entries: ['Central', 'East', 'West'].flatMap((division, d) =>
        range(5).map((n) => ({
          team_id: `${short}-${d}-${n}`, alias: 'BOS', name: `${short} ${division} ${n}`, division: `${name} ${division}`, division_key: `${short}-${division.toLowerCase()}`,
          seed: d * 5 + n, wins: 90, losses: 72, ties: 0, win_percent: 0.5555555, division_games_behind: 1.5,
        })),
      ),
    }));
    const harness = await open(serve('mlb', { conferences }));
    const all = await harness.call('get_standings', { league: 'mlb' });
    expect(all.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(all.json.groups.map((group: { teams: unknown[] }) => group.teams.length)).toEqual([15, 15]);
    expect(all.json.groups[0].teams[0]).toEqual({
      rank: 1, team: 'al Central 1', alias: 'BOS', division: 'American League Central', wins: 90, losses: 72, win_percent: 0.556, division_games_behind: 1.5,
    });
    for (const args of [{ division: 'AL East' }, { division: 'American League East' }, { conference: 'American League', division: 'al-east' }]) {
      const east = await harness.call('get_standings', { league: 'mlb', ...args });
      expect(east.json.groups.map((group: { name: string; teams: unknown[] }) => [group.name, group.teams.length])).toEqual([['American League', 5]]);
    }
  });

  it('returns the WNBA with conference records', async () => {
    const harness = await open(serve('wnba', { conference_tables: tables({ 'Eastern Conference': 7, 'Western Conference': 8 }) }));
    const result = await harness.call('get_standings', { league: 'wnba' });
    expect(result.requests).toHaveLength(1);
    expect(result.json.groups.map((group: { teams: unknown[] }) => group.teams.length)).toEqual([7, 8]);
    expect(result.json.groups[0].teams[0]).toEqual({
      rank: 1, team: 'Eastern Conference 1', alias: 'A1', wins: 11, losses: 1, win_percent: 0.917, conference_wins: 8, conference_losses: 1,
    });
  });

  it('pages college football by whole conferences, listing them all', async () => {
    const harness = await open(serve('ncaaf', { conference_tables: tables(FBS) }));
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const result: Awaited<ReturnType<Harness['call']>> = await harness.call('get_standings', { league: 'ncaaf', offset });
      expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
      expect(result.json.conferences).toEqual(Object.keys(FBS));
      for (const group of result.json.groups) {
        expect(group.teams).toHaveLength(FBS[group.name as keyof typeof FBS]);
        seen.push(group.name);
      }
      offset = result.json.next_offset;
    }
    expect(seen).toEqual(Object.keys(FBS));
  });

  it("fits a league of 365 teams, with full names, in the call's requests and size", async () => {
    const names = range(32).map((n) => `Southwestern Athletic ${n} Conference`);
    const conference_tables = tables(Object.fromEntries(names.map((name, i) => [name, i < 13 ? 12 : 11])));
    for (const { entries } of conference_tables) for (const row of entries) row.name = 'Golden Eagles';
    const teams = conference_tables.flatMap(({ entries }) => entries.map(({ team_id: id, alias }) => ({ id, alias, league: 'ncaab', market: 'Tennessee Technological', name: 'Golden Eagles' })));
    const harness = await open({
      override: (url) => {
        if (url.pathname.endsWith('/standings')) return json({ league: 'ncaab', year: 2026, updated_at: '2026-12-28T12:00:00Z', conferences: [], conference_tables });
        return url.searchParams.has('cursor') ? json({ data: teams.slice(200), next_cursor: null }) : json({ data: teams.slice(0, 200), next_cursor: 'more' });
      },
    });
    const result = await harness.call('get_standings', { league: 'ncaab' });
    expect(result.requests).toHaveLength(3);
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.groups.length).toBeGreaterThan(1);
    expect(result.json.groups[0].teams[0].team).toBe('Tennessee Technological Golden Eagles');
    expect(result.json.conferences).toEqual(names);
    expect(result.json.hint).toContain('of 32');
  });

  it.each([
    ['SEC', 'Southeastern Conference'],
    ['ACC', 'Atlantic Coast Conference'],
    ['Big 10', 'Big Ten Conference'],
    ['big-ten', 'Big Ten Conference'],
    ['Big Ten Conference', 'Big Ten Conference'],
    ['Independents', 'FBS Independents'],
    ['MAC', 'Mid-American Conference'],
    ['Pac-12', 'Pac-12 Conference'],
  ])('finds the college conference people call %s', async (conference, name) => {
    const result = await (await open(serve('ncaaf', { conference_tables: tables(FBS) }))).call('get_standings', { league: 'ncaaf', conference });
    expect(result.json.groups.map((group: { name: string }) => group.name)).toEqual([name]);
    expect(result.json.conferences).toBeUndefined();
  });

  it('asks which conference when a name could be several', async () => {
    const result = await (await open(serve('ncaaf', { conference_tables: tables(FBS) }))).call('get_standings', { league: 'ncaaf', conference: 'Big' });
    expect(result.isError).toBe(true);
    expect(result.json.conferences).toEqual(Object.keys(FBS));
  });

  it('gives the school when teams share a nickname, and keeps the standings when it cannot', async () => {
    const body = { conference_tables: [{ key: 'southeastern', name: 'Southeastern Conference', entries: [entry('sec', 1, 'Tigers'), entry('sec', 2, 'Tigers')] }] };
    const teams = [['Auburn', 1], ['LSU', 2]].map(([market, rank]) => ({ id: `sec-${rank}`, alias: 'X', market, name: 'Tigers', league: 'ncaaf' }));
    const named = await (await open(serve('ncaaf', body, teams))).call('get_standings', { league: 'ncaaf' });
    expect(named.json.groups[0].teams.map((team: { team: string }) => team.team)).toEqual(['Auburn Tigers', 'LSU Tigers']);
    await h?.close();
    const without = await (await open(serve('ncaaf', body))).call('get_standings', { league: 'ncaaf' });
    expect(without.isError).toBe(false);
    expect(without.json.groups[0].teams).toMatchObject([{ team: 'Tigers', team_id: 'sec-1' }, { team: 'Tigers', team_id: 'sec-2' }]);
    expect(without.json.note).toContain('find_teams');
  });

  it('marks only the teams a partial team list leaves ambiguous', async () => {
    const body = { conference_tables: [{ key: 'southeastern', name: 'Southeastern Conference', entries: [entry('sec', 1, 'Tigers'), entry('sec', 2, 'Tigers'), entry('sec', 3, 'Gators')] }] };
    const auburn = [{ id: 'sec-1', alias: 'AUB', market: 'Auburn', name: 'Tigers', league: 'ncaaf' }];
    const result = await (await open(serve('ncaaf', body, auburn))).call('get_standings', { league: 'ncaaf' });
    const teams = result.json.groups[0].teams;
    expect(teams.map((team: { team: string; team_id?: string }) => [team.team, team.team_id])).toEqual([['Auburn Tigers', undefined], ['Tigers', 'sec-2'], ['Gators', undefined]]);
  });

  it('returns the standings when the team list never answers', async () => {
    const body = { conference_tables: [{ key: 'southeastern', name: 'Southeastern Conference', entries: [entry('sec', 1, 'Tigers'), entry('sec', 2, 'Tigers')] }] };
    const harness = await open({
      timeoutMs: 300,
      override: (url, request) =>
        url.pathname.endsWith('/teams')
          ? new Promise<Response>((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true }))
          : serve('ncaaf', body).override!(url, request),
    });
    const result = await harness.call('get_standings', { league: 'ncaaf' });
    expect(result.isError).toBe(false);
    expect(result.json.groups[0].teams).toHaveLength(2);
    expect(result.json.note).toContain("couldn't be read");
  });
});

describe('get_roster', () => {
  it("returns a team's roster by name, marking only players who aren't active", async () => {
    const result = await (await open()).call('get_roster', { league: 'nfl', team: 'Bills' });
    expect(paths(result.requests)).toEqual(['/v1/nfl/teams', `/v1/nfl/teams/${BILLS}/roster`]);
    expect(result.json).toMatchObject({ team: { alias: 'BUF' }, count: 14 });
    expect(result.json.players).toContainEqual({ player: 'Josh Allen', position: 'QB', jersey: '17' });
    expect(result.json.players).toContainEqual({ player: 'Clayton Tune', position: 'QB', status: 'practice_squad' });
  });

  it('filters by position, and lists the positions when none match', async () => {
    const harness = await open();
    expect((await harness.call('get_roster', { league: 'nfl', team: 'Bills', position: 'qb' })).json.count).toBe(3);
    expect((await harness.call('get_roster', { league: 'nfl', team: 'Bills', position: 'GK' })).json.note).toContain('The positions here are QB, RB, WR.');
  });

  it('passes the date, and explains an empty day', async () => {
    const override = (url: URL) => (url.pathname.endsWith('/roster') ? json({ data: [], players: [], next_cursor: null }) : undefined);
    const result = await (await open({ override })).call('get_roster', { league: 'nfl', team: BILLS, date: '2026-11-01' });
    expect(query(result.requests[0]!).date).toBe('2026-11-01');
    expect(result.json.note).toContain('no roster for this team on 2026-11-01');
  });

  it('returns a published depth chart, starter first', async () => {
    const result = await (await open()).call('get_roster', { league: 'nfl', team: 'Bills', view: 'depth_chart' });
    expect(result.json.derived).toBe(false);
    expect(result.json.depth_chart.offense.QB[0]).toBe('Josh Allen');
    expect(result.json).not.toHaveProperty('note');
  });

  it("says a soccer lineup is Statpad's estimate", async () => {
    const result = await (await open()).call('get_roster', { league: 'epl', team: ARSENAL, view: 'depth_chart' });
    expect(result.json.derived).toBe(true);
    expect(result.json.depth_chart.lineup.AM).toEqual(['Martin Ødegaard']);
    expect(result.json.note).toContain("isn't a confirmed lineup");
  });

  it('says when a team has no depth chart', async () => {
    const result = await (await open()).call('get_roster', { league: 'mlb', team: 'Brewers', view: 'depth_chart' });
    expect(result.isError).toBe(false);
    expect(result.json.note).toContain('no MLB depth chart for Milwaukee Brewers');
  });

  it("returns both sides of a game with starters first, and one side with team", async () => {
    const harness = await open();
    const both = await harness.call('get_roster', { league: 'epl', game_id: EPL_GAME });
    expect(both.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(both.json.players.filter((player: { starter?: boolean }) => player.starter)).toHaveLength(22);
    expect(both.json.players.slice(0, 11).every((player: { team: string; starter?: boolean }) => player.team === 'AVL' && player.starter)).toBe(true);
    const one = await harness.call('get_roster', { league: 'epl', game_id: EPL_GAME, team: 'AVL' });
    expect(one.json.players.every((player: { team: string }) => player.team === 'AVL')).toBe(true);
    expect((await harness.call('get_roster', { league: 'nfl', game_id: NFL_GAME })).json.note).toContain("doesn't mark the starters");
  });

  it('takes a nickname for one side of a game, and asks when both sides match', async () => {
    const harness = await open();
    const bills = await harness.call('get_roster', { league: 'nfl', game_id: NFL_GAME, team: 'Bills' });
    expect(bills.json.players.every((player: { team: string }) => player.team === 'BUF')).toBe(true);
    expect((await harness.call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'vikings' })).isError).toBe(false);
    expect((await harness.call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'ill' })).isError).toBe(true);

    const detail = fixture<{ away_team: object; home_team: object }>('nba-bucks-at-knicks/game.json');
    const override = (url: URL) =>
      url.pathname.endsWith(NBA_GAME)
        ? json({ ...detail, away_team: { ...detail.away_team, market: 'Los Angeles', name: 'Clippers' }, home_team: { ...detail.home_team, market: 'Los Angeles', name: 'Lakers' } })
        : undefined;
    const both = await (await open({ override })).call('get_roster', { league: 'nba', game_id: NBA_GAME, team: 'Los Angeles' });
    expect(both.json.message).toContain('matches both teams');
  });

  it('says a game that has not started has no roster yet', async () => {
    const detail = fixture<{ game: object }>('nba-bucks-at-knicks/game.json');
    const override = (url: URL) => {
      if (url.pathname.endsWith('/roster')) return json({ data: [], players: [], next_cursor: null, seq: 1 });
      return url.pathname.endsWith(NBA_GAME) ? json({ ...detail, game: { ...detail.game, status: 'scheduled' } }) : undefined;
    };
    expect((await (await open({ override })).call('get_roster', { league: 'nba', game_id: NBA_GAME })).json.note).toContain("isn't in yet");
  });

  it.each([
    ['neither team nor game', {}],
    ['a depth chart of a game', { game_id: NFL_GAME, view: 'depth_chart' }],
    ['a date with a game', { game_id: NFL_GAME, date: '2026-12-01' }],
  ])('rejects %s before any request', async (_name, args) => {
    const result = await (await open()).call('get_roster', { league: 'nfl', ...args });
    expect(result.isError).toBe(true);
    expect(result.requests).toHaveLength(0);
  });
});

describe('get_injuries', () => {
  it("lists a team's injuries through the API filter", async () => {
    const result = await (await open()).call('get_injuries', { league: 'nfl', team: 'Bills' });
    expect(query(result.requests.at(-1)!)).toMatchObject({ team_id: BILLS });
    expect(result.json.count).toBe(6);
  });

  it('counts by status and filters by status and player', async () => {
    const harness = await open();
    const all = await harness.call('get_injuries', { league: 'nfl' });
    expect(Object.values(all.json.by_status as Record<string, number>).reduce((sum, count) => sum + count, 0)).toBe(all.json.count);
    const questionable = await harness.call('get_injuries', { league: 'nfl', status: 'questionable' });
    expect(questionable.json.count).toBe(all.json.by_status.questionable);
    const name = questionable.json.injuries[0].player as string;
    expect((await harness.call('get_injuries', { league: 'nfl', player: name.toUpperCase() })).json.count).toBe(1);
    expect((await harness.call('get_injuries', { league: 'nfl', player: 'nobody' })).json.note).toContain('No open injury matches "nobody"');
  });

  it('pages with offset without skipping or repeating anyone', async () => {
    const page = fixture<{ data: object[]; players: object[] }>('league/nfl-injuries.json');
    const data = Array.from({ length: 200 }, (_, index) => ({ ...page.data[0], id: String(index), comment: `row ${index}` }));
    const override = (url: URL) => (url.pathname.endsWith('/injuries') ? json({ ...page, data, next_cursor: null }) : undefined);
    const harness = await open({ override });
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { json: body, tokens } = await harness.call('get_injuries', { league: 'nfl', offset });
      expect(tokens).toBeLessThanOrEqual(TARGET_TOKENS);
      seen.push(...body.injuries.map((row: { comment: string }) => row.comment));
      offset = body.next_offset;
    }
    expect(seen).toEqual(data.map((row) => row.comment));
    expect((await harness.call('get_injuries', { league: 'nfl', offset: 500 })).json.note).toContain('There are 200');
  });

  it('says so when the league has more injuries than a call can read', async () => {
    const page = fixture<{ data: object[] }>('league/nfl-injuries.json');
    const override = (url: URL) => (url.pathname.endsWith('/injuries') ? json({ ...page, next_cursor: 'more' }) : undefined);
    const result = await (await open({ override })).call('get_injuries', { league: 'nfl' });
    expect(result.requests).toHaveLength(3);
    expect(result.json).toMatchObject({ truncated: true });
    expect(result.json.note).toContain('Pass team for a complete list');
  });

  it("tells a league without reports from one with nobody hurt, and warns about college's gaps", async () => {
    const harness = await open();
    expect((await harness.call('get_injuries', { league: 'epl' })).json.note).toContain('no Premier League injury reports');
    expect((await harness.call('get_injuries', { league: 'nhl' })).json.note).toBe('Statpad lists no open injuries for NHL right now.');
    expect((await harness.call('get_injuries', { league: 'ncaaf' })).json.note).toContain('Not every team publishes');
  });
});

describe('get_transactions', () => {
  it('reads the last 7 days by default, newest first, with team names', async () => {
    const result = await (await open()).call('get_transactions', { league: 'nba' });
    expect(query(result.requests[0]!).since).toBe('2026-12-19T00:00:00Z');
    const dates = result.json.transactions.map((move: { date: string }) => move.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(result.json.transactions[0]).toMatchObject({ type: 'signed', description: 'Signed G Blake Wesley to a rest-of-season contract.' });
  });

  it('names the player when the description does not, and searches both', async () => {
    const harness = await open();
    const result = await harness.call('get_transactions', { league: 'epl', since: '2026-12-01' });
    expect(result.json.transactions.at(-1)).toMatchObject({ type: 'roster_joined', player: expect.any(String) });
    expect((await harness.call('get_transactions', { league: 'epl', since: '2026-12-01', player: 'casey' })).json.count).toBe(1);
  });

  it('says where the read stopped when there are more moves than a call can read', async () => {
    const page = fixture<object>('league/nba-transactions.json');
    const override = (url: URL) => (url.pathname.endsWith('/transactions') ? json({ ...page, next_cursor: 'more' }) : undefined);
    const result = await (await open({ override })).call('get_transactions', { league: 'nba', since: '2026-01-01' });
    expect(result.json.truncated).toBe(true);
    expect(result.json.next_cursor).toContain('|');
    expect(result.json.note).toMatch(/^This part covers 2026-\d\d-\d\d to 2026-12-20/);
    const later = await h!.call('get_transactions', { league: 'nba', since: '2026-01-01', cursor: 'more|||', player: 'nobody at all' });
    expect(query(later.requests[0]!)).toMatchObject({ since: '2026-01-01T00:00:00Z', cursor: 'more' });
    expect(later.json.note).toMatch(/^No move in this part matches\. This part covers/);
    expect((await h!.call('get_transactions', { league: 'nba', cursor: 'nonsense' })).json.message).toContain('not from get_transactions');
  });

  it('reaches every move once by cursor, whether or not the team list is in memory, while others are added and removed', async () => {
    const day = (index: number) => `2026-10-${String(1 + Math.floor(index / 50)).padStart(2, '0')}`;
    const move = (index: number, id = `t${String(index).padStart(5, '0')}`) => ({
      id, league: 'nba', type: 'signed', description: `Signed player number ${id} to a contract.`, player_id: null, from_team_id: null, to_team_id: null,
      effective_on: day(index), announced_at: `${day(index)}T07:00:00Z`, derived: false,
    });
    const original = Array.from({ length: 1300 }, (_, index) => move(index));
    let moves = original;
    const override = (url: URL) => {
      if (!url.pathname.endsWith('/transactions')) return undefined;
      const after = url.searchParams.get('cursor');
      const rest = after ? moves.filter((entry) => `${entry.announced_at} ${entry.id}` > after) : moves;
      const data = rest.slice(0, Number(url.searchParams.get('limit')));
      const last = data.at(-1);
      return json({ data, players: [], next_cursor: last && data.length < rest.length ? `${last.announced_at} ${last.id}` : null });
    };
    const harness = await open({ override });
    const seen: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    do {
      if (calls % 2 === 0) forgetTeams();
      const result = await harness.call('get_transactions', { league: 'nba', since: '2026-10-01', ...(cursor ? { cursor } : {}) });
      expect(result.isError).toBe(false);
      expect(result.requests.length).toBeLessThanOrEqual(3);
      seen.push(...result.json.transactions.map((row: { description: string }) => /number (\S+)/.exec(row.description)![1]));
      cursor = result.json.next_cursor;
      calls += 1;
      if (calls === 2) moves = [move(0, 't00000a'), move(0, 't00000b'), ...original].sort((a, b) => (`${a.announced_at} ${a.id}` < `${b.announced_at} ${b.id}` ? -1 : 1));
      if (calls === 4) moves = original.filter((_, index) => index !== 1 && index !== 2);
    } while (cursor && calls < 100);
    expect(cursor).toBeUndefined();
    expect(new Set(seen).size).toBe(seen.length);
    const kept = original.map(({ id }) => id).filter((id) => id !== 't00001' && id !== 't00002');
    expect(kept.filter((id) => !seen.includes(id))).toEqual([]);
  });

  it('moves past a row too long for one result', async () => {
    const page = fixture<{ data: object[] }>('league/nba-transactions.json');
    const data = page.data.map((entry) => ({ ...entry, description: 'x'.repeat(30_000) }));
    const override = (url: URL) => (url.pathname.endsWith('/transactions') ? json({ ...page, data, next_cursor: null }) : undefined);
    const result = await (await open({ override })).call('get_transactions', { league: 'nba' });
    expect(result.isError).toBe(false);
    expect(result.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(result.json.transactions[0].description).toMatch(/^x{999}…$/);
    expect(result.json.next_cursor).toBeDefined();
  });

  it('says to start again when so many moves were added that a cursor would skip some', async () => {
    const move = (index: number, id: string) => ({
      id, league: 'nba', type: 'signed', description: `Signed ${id}.`, player_id: null, from_team_id: null, to_team_id: null,
      effective_on: '2026-10-01', announced_at: `2026-10-01T07:00:00.${String(index).padStart(6, '0')}Z`, derived: false,
    });
    const original = Array.from({ length: 1300 }, (_, index) => move(1000 + index, `t${index}`));
    let moves = original;
    const override = (url: URL) => {
      if (!url.pathname.endsWith('/transactions')) return undefined;
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const to = from + Number(url.searchParams.get('limit'));
      return json({ data: moves.slice(from, to), players: [], next_cursor: to < moves.length ? String(to) : null });
    };
    const harness = await open({ override });
    const first = await harness.call('get_transactions', { league: 'nba', since: '2026-10-01' });
    moves = [...Array.from({ length: first.json.transactions.length + 1 }, (_, index) => move(index, `late${index}`)), ...original];
    const next = await harness.call('get_transactions', { league: 'nba', since: '2026-10-01', cursor: first.json.next_cursor });
    expect(next.isError).toBe(true);
    expect(next.json.message).toContain('Call again without cursor');
  });

  it('tells a league without transactions from a quiet week', async () => {
    const override = (url: URL) => (url.pathname === '/v1/ncaab/transactions' ? json({ data: [], players: [], next_cursor: null }) : undefined);
    const harness = await open({ override });
    expect((await harness.call('get_transactions', { league: 'ncaab' })).json.note).toBe("Statpad doesn't have NCAA men's basketball transactions.");
    expect((await harness.call('get_transactions', { league: 'nhl' })).json.note).toContain('no NHL moves since 2026-12-19');
  });
});

describe('get_transactions for the transfer portal', () => {
  const move = (type: string, from: string | null, to: string | null, description: string) => ({
    id: type, league: 'ncaaf', type, description, player_id: null, from_team_id: from, to_team_id: to,
    effective_on: '2026-12-25', announced_at: '2026-12-31T19:00:00Z', derived: false,
  });

  it('says that the list is not complete, with moves and without', async () => {
    const data = [move('portal_committed', 'old', 'new', 'QB Sam Reed committed to Utah from Baylor.'), move('portal_entered', 'old', null, 'QB Sam Reed entered the transfer portal from Baylor.')];
    let moves: object[] = data;
    const override = (url: URL) => (url.pathname.endsWith('/transactions') ? json({ data: moves, players: [], next_cursor: null }) : undefined);
    const harness = await open({ override });
    const result = await harness.call('get_transactions', { league: 'ncaaf' });
    expect(result.json.count).toBe(2);
    expect(result.json.note).toContain("list isn't complete");
    moves = [];
    const empty = await harness.call('get_transactions', { league: 'ncaaf' });
    expect(empty.json.note).toContain("list isn't complete");
    expect(empty.json.note).toContain('no NCAA football moves since');
  });
});

describe('get_player', () => {
  it('takes the exact name over a similar one, and says who else it could be', async () => {
    const result = await (await open()).call('get_player', { league: 'nfl', player: 'Josh Allen' });
    expect(result.requests).toHaveLength(3);
    expect(result.json.player).toMatchObject({ id: ALLEN, name: 'Josh Allen', position: 'QB', team: 'Buffalo Bills' });
    expect(result.json.other_matches).toMatchObject([{ name: 'Josh Hines-Allen', team: 'Jacksonville Jaguars' }]);
    expect(result.json.season_stats.find((line: { category: string }) => line.category === 'passing')).toMatchObject({ season: 2026, games: 15, stats: { yards: 3668 } });
  });

  it('pages the stat lines of a long career', async () => {
    const line = { player_id: ALLEN, season_type: 'REG', category: 'passing', team_id: null, games: 17, version: 1, stats: Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`a_long_stat_code_${index}`, index])) };
    const data = Array.from({ length: 40 }, (_, index) => ({ ...line, season_year: 2026 - index }));
    const override = (url: URL) => (url.pathname.endsWith('/stats') ? json({ data, next_cursor: null }) : undefined);
    const harness = await open({ override });
    const seasons: number[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { json: page, tokens } = await harness.call('get_player', { league: 'nfl', player: ALLEN, offset });
      expect(tokens).toBeLessThanOrEqual(MAX_TOKENS);
      seasons.push(...page.season_stats.map((row: { season: number }) => row.season));
      offset = page.next_offset;
    }
    expect(seasons).toEqual(data.map((row) => row.season_year));
  });

  it('finds the team of a player read by id', async () => {
    const result = await (await open()).call('get_player', { league: 'nfl', player: ALLEN, season: 2026, season_type: 'REG' });
    expect(result.json.player.team).toBe('Buffalo Bills');
    expect(result.json).not.toHaveProperty('other_matches');
    const stats = result.requests.find((request) => request.url.includes('/stats'))!;
    expect(query(stats)).toMatchObject({ season_year: '2026', season_type: 'REG' });
  });

  it('returns matches instead of guessing between partial names or taking a suggestion', async () => {
    const page = fixture<{ data: object[] }>('league/nfl-players-josh-allen.json');
    const answer = (data: object[], ambiguous: boolean) => ({
      override: (url: URL) => (url.pathname.endsWith('/players') ? json({ ...page, data, ambiguous }) : undefined),
    });
    const partial = await (await open(answer(page.data.map((entry) => ({ ...entry, match: 'partial' })), true))).call('get_player', { league: 'nfl', player: 'allen' });
    expect(partial.requests).toHaveLength(1);
    expect(partial.json.matches).toHaveLength(2);
    expect(partial.json).not.toHaveProperty('player');
    await h!.close();
    const suggestion = await (await open(answer([{ ...page.data[0], match: 'suggestion' }], false))).call('get_player', { league: 'nfl', player: 'josh alen' });
    expect(suggestion.json.matches).toHaveLength(1);
    expect(suggestion.json.hint).toContain('confirm the player');
  });

  it('says when nobody matches', async () => {
    const result = await (await open()).call('get_player', { league: 'nba', player: 'zzqx' });
    expect(result.isError).toBe(false);
    expect(result.json.note).toContain('No NBA player matches "zzqx"');
  });

  it('says when the player has no season stats', async () => {
    const override = (url: URL) => (url.pathname.endsWith('/stats') ? json({ data: [], next_cursor: null }) : undefined);
    const result = await (await open({ override })).call('get_player', { league: 'nfl', player: 'Josh Allen' });
    expect(result.json.note).toContain('no season stats for this player');
  });
});

describe('get_leaders', () => {
  it('ranks the current season, finds the category, and warns about a rate without a minimum', async () => {
    const result = await (await open()).call('get_leaders', { league: 'nba', stat: 'points_per_game', limit: 5 });
    expect(new URL(result.requests[0]!.url).pathname).toBe('/v1/nba/seasons/2026/REG/leaders');
    expect(query(result.requests[0]!)).toMatchObject({ category: 'basketball', stat: 'points_per_game', order: 'desc' });
    expect(result.json.leaders[0]).toEqual({ rank: 1, player: 'Luka Doncic', position: 'G', value: 36 });
    expect(result.json.note).toContain('No minimum was applied');
    expect((await h!.call('get_leaders', { league: 'nba', stat: 'points_per_game', min_games: 10 })).json).not.toHaveProperty('note');
  });

  it("ranks one team's players, keeping their league rank", async () => {
    const page = fixture<{ data: { player_id: string }[] }>('league/nba-leaders-points-per-game.json');
    const second = page.data[1]!.player_id;
    const override = (url: URL) => (url.pathname.endsWith('/roster') ? json({ data: [{ player_id: second }], players: [], next_cursor: null }) : undefined);
    const result = await (await open({ override })).call('get_leaders', { league: 'nba', stat: 'points_per_game', team: 'Knicks' });
    expect(result.json.leaders).toEqual([{ rank: 2, player: 'Anthony Edwards', position: 'G', value: 33.25 }]);
    expect(result.json.note).toContain('current roster');
    expect(result.requests.length).toBeLessThanOrEqual(3);
  });

  it('reads on from a cursor to the last player, keeping ranks, with and without a team', async () => {
    const players = Array.from({ length: 1700 }, (_, index) => ({ id: `p${index}`, full_name: `Player ${index + 1}`, primary_position: 'G' }));
    const roster = [3, 4, 700, 1650].map((index) => ({ player_id: `p${index}` }));
    const override = (url: URL) => {
      if (url.pathname.endsWith('/roster')) return json({ data: roster, players: [], next_cursor: null });
      if (!url.pathname.endsWith('/leaders')) return undefined;
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const rows = players.slice(from, from + Number(url.searchParams.get('limit')));
      const to = from + rows.length;
      return json({ data: rows.map(({ id }, index) => ({ player_id: id, value: 5000 - from - index })), players: rows, next_cursor: to < players.length ? String(to) : null });
    };
    const harness = await open({ override });
    const read = async (args: object, limit: number) => {
      const ranks: number[] = [];
      let cursor: string | undefined;
      let calls = 0;
      do {
        const result = await harness.call('get_leaders', { league: 'nba', stat: 'points', limit, ...args, ...(cursor ? { cursor } : {}) });
        expect(result.isError).toBe(false);
        expect(result.requests.length).toBeLessThanOrEqual(3);
        ranks.push(...result.json.leaders.map((leader: { rank: number }) => leader.rank));
        cursor = result.json.next_cursor;
        if (cursor && result.json.leaders.length < limit) expect(result.json.note).toContain('read on');
        calls += 1;
      } while (cursor && calls < 50);
      return ranks;
    };
    expect(await read({}, 50)).toEqual(players.map((_, index) => index + 1));
    expect(await read({ team: 'Knicks' }, 1)).toEqual([4, 5, 701, 1651]);
    expect(await read({ team: 'Knicks' }, 10)).toEqual([4, 5, 701, 1651]);
    expect((await harness.call('get_leaders', { league: 'nba', stat: 'points', cursor: 'nonsense' })).json.message).toContain('not from get_leaders');
  });

  it('finds a stat the sport has in more than one place', async () => {
    const result = await (await open()).call('get_leaders', { league: 'nhl', stat: 'time_on_ice' });
    expect(result.json.categories).toEqual(['skaters', 'goalies']);
  });

  it('ranks low-is-better stats from the lowest', async () => {
    const result = await (await open()).call('get_leaders', { league: 'nhl', stat: 'goals_against_average' });
    expect(query(result.requests[0]!)).toMatchObject({ category: 'goalies', order: 'asc' });
  });

  it('asks for the category when a stat is in several, before any request', async () => {
    const result = await (await open()).call('get_leaders', { league: 'nfl', stat: 'yards' });
    expect(result.json.error).toBe('invalid_argument');
    expect(result.json.categories).toEqual(expect.arrayContaining(['passing', 'rushing', 'receiving']));
    expect(result.requests).toHaveLength(0);
  });

  it('lists the codes for a stat Statpad does not have', async () => {
    const result = await (await open()).call('get_leaders', { league: 'nba', stat: 'ppg' });
    expect(result.isError).toBe(true);
    expect(result.json.stats.basketball).toContain('points_per_game');
  });

  it('says when a league has no season stats, whether Statpad answers 404 or an empty list', async () => {
    const harness = await open();
    expect((await harness.call('get_leaders', { league: 'mlb', category: 'batting', stat: 'home_runs' })).json).toMatchObject({
      leaders: [],
      note: 'Statpad has no MLB season stats for the 2026 regular season.',
    });
    await harness.close();
    const override = (url: URL) => (url.pathname.endsWith('/leaders') ? json({ data: [], players: [], next_cursor: null }) : undefined);
    const college = await (await open({ override })).call('get_leaders', { league: 'ncaaf', category: 'rushing', stat: 'yards', season_type: 'PST' });
    expect(college.json.note).toContain('under REG');
  });

  it('still reports a key that may not read the league', async () => {
    const override = () => problem(403, 'forbidden', 'The plan does not include nba.');
    const result = await (await open({ override })).call('get_leaders', { league: 'nba', stat: 'points' });
    expect(result.json.error).toBe('forbidden');
  });
});

describe('team totals and score by period', () => {
  const stats = { offense: { yards: 256 }, passing: { net_yards: 114 } };
  const withTotals = () => {
    const detail = fixture<{ away_team: { id: string }; home_team: { id: string } }>('nfl-bills-at-vikings/game.json');
    const box = fixture<object>('nfl-bills-at-vikings/boxscore.json');
    const teams = [detail.away_team, detail.home_team].map(({ id }) => ({ game_id: NFL_GAME, team_id: id, stats, version: 1 }));
    const period_scores = [
      { team_id: detail.home_team.id, period: 1, period_type: 'regular', points: 3 },
      { team_id: detail.away_team.id, period: 1, period_type: 'regular', points: 7 },
      { team_id: detail.away_team.id, period: 5, period_type: 'overtime', points: 3 },
    ];
    return { override: (url: URL) => (url.pathname.endsWith('/boxscore') ? json({ ...box, teams, period_scores }) : undefined) };
  };

  it('adds both to the box score, and narrows the totals with the filters', async () => {
    const harness = await open(withTotals());
    const full = await harness.call('get_box_score', { league: 'nfl', game_id: NFL_GAME });
    expect(full.tokens).toBeLessThanOrEqual(TARGET_TOKENS);
    expect(full.json.score_by_period).toEqual([{ period: 1, away: 7, home: 3 }, { period: 5, type: 'overtime', away: 3 }]);
    expect(full.json.team_totals).toEqual([{ team: 'BUF', stats }, { team: 'MIN', stats }]);
    expect(full.json).not.toHaveProperty('note');
    const passing = await harness.call('get_box_score', { league: 'nfl', game_id: NFL_GAME, team: 'MIN', category: 'passing' });
    expect(passing.json.team_totals).toEqual([{ team: 'MIN', stats: { passing: { net_yards: 114 } } }]);
    expect((await harness.call('get_box_score', { league: 'nfl', game_id: NFL_GAME, player: 'allen' })).json).not.toHaveProperty('team_totals');
  });

  it('says when a game has neither', async () => {
    const result = await (await open()).call('get_box_score', { league: 'nfl', game_id: NFL_GAME });
    expect(result.json.note).toContain('no team totals or score by period for this game');
  });
});

describe('find_games by week number', () => {
  it("looks the week up in the league's weeks", async () => {
    const result = await (await open()).call('find_games', { league: 'nfl', week_number: 12 });
    const week = fixture<{ data: { id: string; sequence: number }[] }>('league/nfl-weeks.json').data.find((entry) => entry.sequence === 12)!;
    expect(paths(result.requests)).toEqual(['/v1/nfl/weeks', '/v1/nfl/games']);
    expect(query(result.requests[1]!).week_id).toBe(week.id);
    expect(result.json).toMatchObject({ week_number: 12, week_id: week.id });
  });

  it('says which weeks there are', async () => {
    const result = await (await open()).call('find_games', { league: 'nfl', week_number: 2 });
    expect(result.isError).toBe(true);
    expect(result.json.message).toContain('weeks 9 to 18');
  });
});

describe('a league with more teams than a page', () => {
  const team = (index: number, market: string) => ({
    id: `01a1b987-0000-7000-8000-${String(index).padStart(12, '0')}`, league: 'ncaab', market, name: 'Team', alias: `T${index}`, venue_id: null, active: true, version: 1, updated_at: '2026-12-01T00:00:00Z',
  });
  const first = Array.from({ length: 500 }, (_, index) => team(index, `College ${index}`));
  const last = team(900, 'UConn');
  const override = (url: URL) => {
    if (url.pathname === '/v1/ncaab/teams') return json(url.searchParams.has('cursor') ? { data: [last], next_cursor: null } : { data: first, next_cursor: 'two' });
    if (url.pathname === '/v1/ncaab/games') return json({ data: [], teams: [], live_states: [], next_cursor: null });
    return undefined;
  };

  it('finds a team on the second page, then reads the list from memory', async () => {
    const harness = await open({ override });
    expect((await harness.call('find_teams', { league: 'ncaab', query: 'UConn' })).json.teams[0].id).toBe(last.id);
    const games = await harness.call('find_games', { league: 'ncaab', date: 'today', team: 'UConn' });
    expect(games.requests).toHaveLength(1);
    expect(query(games.requests[0]!).team_id).toBe(last.id);
  });

  it('says the league has no transactions without looking up the team', async () => {
    const none = (url: URL) => (url.pathname.endsWith('/transactions') ? json({ data: [], players: [], next_cursor: null }) : override(url));
    const result = await (await open({ override: none })).call('get_transactions', { league: 'ncaab', team: 'College 3' });
    expect(result.json.note).toBe("Statpad doesn't have NCAA men's basketball transactions.");
    expect(result.requests).toHaveLength(1);
  });

  it('does not take a nickname from part of the list, but takes a school', async () => {
    const some = (url: URL) =>
      url.pathname === '/v1/ncaab/teams' && !url.searchParams.has('cursor')
        ? json({ data: [{ ...first[0]!, market: 'Little Rock', name: 'Trojans' }, ...first.slice(1)], next_cursor: 'two' })
        : override(url);
    const harness = await open({ override: some });
    const nickname = await harness.call('find_games', { league: 'ncaab', live: true, team: 'Trojans' });
    expect(nickname.isError).toBe(true);
    expect(nickname.json.message).toContain('Call find_teams for its id');
    expect((await harness.call('find_games', { league: 'ncaab', live: true, team: 'Little Rock' })).json.team.id).toBe(first[0]!.id);
  });

  it('asks for the id when the call has no request left for the second page', async () => {
    const result = await (await open({ override })).call('find_games', { league: 'ncaab', live: true, team: 'UConn' });
    expect(result.isError).toBe(true);
    expect(result.json.message).toContain('Call find_teams for its id');
  });
});
