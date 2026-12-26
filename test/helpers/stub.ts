import { existsSync, readFileSync } from 'node:fs';

import type { Change, Game, GameDetail, LiveState, Play, Team } from '@statpad/sdk';

import { localParts } from '../../src/time.js';

export const TEST_KEY = 'sporty_AbCdEfGhIjKlMnOp.QRSTUVWXYZabcdefghijklmnopqrstuvwxyz012345w';

export const NFL_GAME = '01a1cca4-3e00-7e94-bcef-b47bbed025f0';
export const EPL_GAME = '01a1cca4-bb93-77d8-8fd9-e865faca45b5';
export const NBA_GAME = '01a1cc95-20c8-7721-84c6-e62c8742d14f';
export const NHL_GAME = '01a1e5f6-713e-7a47-b1d5-dbb74e828b61';
export const MLB_GAME = '01a2335a-41d3-7c5c-9a0b-5c565b0b6f26';
export const NCAAF_GAME = '01a1b987-64e7-74e3-8db1-b939d352190d';
export const JAX_AT_BAL = '01a1b987-644f-7459-b8e0-810b314f71da';
export const ARSENAL = '01a1cd8e-b1e0-7240-bcc2-3f12b6d742fe';
export const BILLS = '01a1cca4-3e05-7c90-a80f-05893446d191';

export function fixture<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8')) as T;
}

interface Sample {
  dir: string;
  league: string;
}

const SAMPLES: Record<string, Sample> = {
  [NFL_GAME]: { dir: 'nfl-bills-at-vikings', league: 'nfl' },
  [EPL_GAME]: { dir: 'epl-man-utd-aston-villa', league: 'epl' },
  [NBA_GAME]: { dir: 'nba-bucks-at-knicks', league: 'nba' },
  [NHL_GAME]: { dir: 'nhl-panthers-at-capitals', league: 'nhl' },
  [MLB_GAME]: { dir: 'mlb-brewers-at-rays', league: 'mlb' },
};

const LIVE_LEAGUES = new Set(['nfl', 'ncaaf', 'epl', 'nba', 'nhl', 'mlb']);
const WEEK_LEAGUES = new Set(['nfl', 'ncaaf']);

/** The game reads the stub serves: the samples and the getGame example from api/openapi.yaml. */
function gameDetails(live: boolean): Map<string, GameDetail> {
  const details = new Map<string, GameDetail>();
  details.set(NFL_GAME, fixture<GameDetail>(`nfl-bills-at-vikings/${live ? 'game-live' : 'game'}.json`));
  details.set(EPL_GAME, fixture<GameDetail>('epl-man-utd-aston-villa/game.json'));
  details.set(NBA_GAME, fixture<GameDetail>('nba-bucks-at-knicks/game.json'));
  details.set(NHL_GAME, fixture<GameDetail>('nhl-panthers-at-capitals/game.json'));
  details.set(MLB_GAME, fixture<GameDetail>('mlb-brewers-at-rays/game.json'));
  details.set(NCAAF_GAME, fixture<GameDetail>('openapi/getGame.json'));
  return details;
}

/**
 * The schedule and team list per league. Statpad publishes no samples of listGames or
 * listTeams, so these come from the listGames, listTeams and getGame examples in
 * api/openapi.yaml, joined with the games and teams of the samples. See fixtures/README.md.
 */
function leagueData(details: Map<string, GameDetail>): Record<string, { games: Game[]; teams: Team[] }> {
  const listGames = fixture<{ data: Game[]; teams: Team[] }>('openapi/listGames.json');
  const listTeams = fixture<{ data: Team[] }>('openapi/listTeams.json');
  const nfl = details.get(NFL_GAME)!;
  const epl = details.get(EPL_GAME)!;
  const ncaaf = details.get(NCAAF_GAME)!;
  const nba = details.get(NBA_GAME)!;
  const nhl = details.get(NHL_GAME)!;
  const mlb = details.get(MLB_GAME)!;
  const byMarket = (a: Team, b: Team) => a.market.localeCompare(b.market) || a.name.localeCompare(b.name);
  const unique = (teams: Team[]) => [...new Map(teams.map((team) => [team.id, team])).values()].sort(byMarket);
  return {
    nfl: { games: [...listGames.data, nfl.game], teams: unique([...listTeams.data, ...listGames.teams, nfl.away_team, nfl.home_team]) },
    ncaaf: { games: [ncaaf.game], teams: unique([ncaaf.away_team, ncaaf.home_team]) },
    epl: { games: [epl.game], teams: unique([epl.away_team, epl.home_team]) },
    nba: { games: [nba.game], teams: unique([nba.away_team, nba.home_team]) },
    nhl: { games: [nhl.game], teams: unique([nhl.away_team, nhl.home_team]) },
    mlb: { games: [mlb.game], teams: unique([mlb.away_team, mlb.home_team]) },
  };
}

export interface StubOptions {
  /** Serve the in-progress read of the NFL sample, game-live.json, instead of the final one. */
  live?: boolean;
  /** Requests left in the period, for the RateLimit header. */
  remaining?: number;
  /** The oldest seq a sample's change stream still holds. */
  minSeq?: number;
  /** Replaces a league's teams. */
  teams?: Record<string, Team[]>;
  /** Replaces the NFL sample's plays. */
  plays?: Play[];
  /** Answers instead of the router when it returns a response. */
  override?: (url: URL, request: Request) => Response | Promise<Response> | undefined;
}

export interface Stub {
  fetch: typeof fetch;
  requests: Request[];
}

export function createStub(options: StubOptions = {}): Stub {
  const details = gameDetails(options.live ?? false);
  const leagues = leagueData(details);
  for (const [league, teams] of Object.entries(options.teams ?? {})) leagues[league] = { games: leagues[league]?.games ?? [], teams };
  const requests: Request[] = [];

  const fetchStub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    requests.push(request);
    const url = new URL(request.url);
    const overridden = await options.override?.(url, request);
    if (overridden) return overridden;
    if (request.headers.get('Authorization') !== `Bearer ${TEST_KEY}`) {
      return problem(401, 'unauthorized', 'The API key is missing, unknown or revoked.', {}, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
    }
    return withLimits(route(url, request), options.remaining ?? 499_120);
  };

  function route(url: URL, _request: Request): Response {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'v1') return problem(404, 'not_found', 'No such endpoint.');
    if (parts.length === 2 && parts[1] === 'leagues') return json(fixture('leagues.json'));
    const league = parts[1]!;
    if (!LIVE_LEAGUES.has(league)) return problem(403, 'forbidden', `The plan does not include ${league}.`);
    const data = leagues[league]!;
    const resource = parts[2];

    if (resource === 'teams' && parts.length === 3) return json({ data: data.teams, next_cursor: null });
    if (resource !== 'games') return leagueResource(url, league, parts);
    if (parts.length === 3) {
      const states = [...details.values()].flatMap((detail) => (detail.live_state ? [detail.live_state] : []));
      return listGames(url, league, data.games, data.teams, states);
    }

    const gameId = parts[3]!;
    const detail = details.get(gameId);
    if (!detail || detail.game.league !== league) return problem(404, 'not_found', `No game ${gameId} in ${league}.`);
    const sample = SAMPLES[gameId];
    switch (parts[4]) {
      case undefined:
        return json(detail);
      case 'plays':
        return listPlays(url, sample, options.plays);
      case 'play-groups':
        return sample && hasFile(sample, 'play-groups.json') ? json(fixture(`${sample.dir}/play-groups.json`)) : json({ data: [], next_cursor: null, seq: detail.seq });
      case 'boxscore':
        return sample ? json(fixture(`${sample.dir}/boxscore.json`)) : missing();
      case 'roster':
        return sample ? json(fixture(`${sample.dir}/roster.json`)) : missing();
      case 'changes':
        return listChanges(url, gameId, sample, options.minSeq ?? 1);
      default:
        return problem(404, 'not_found', 'No such endpoint.');
    }
  }

  return { fetch: fetchStub as typeof fetch, requests };
}

/** The reads outside games, from fixtures/league. A read without a fixture answers as the API does when it has no data. */
function leagueResource(url: URL, league: string, parts: string[]): Response {
  const file = (name: string) => json(fixture(`league/${name}.json`));
  const query = url.searchParams;
  const empty = { data: [], players: [], next_cursor: null };
  switch (parts[2]) {
    case 'standings':
      return hasLeagueFile(`${league}-standings`) ? file(`${league}-standings`) : problem(404, 'not_found', 'Standings are not available for this league.');
    case 'weeks':
      return WEEK_LEAGUES.has(league) ? file('nfl-weeks') : problem(400, 'bad_request', `${league} doesn't play in weeks.`);
    case 'injuries': {
      if (!hasLeagueFile(`${league}-injuries`)) return json(empty);
      const page = fixture<{ data: { team_id: string }[] }>(`league/${league}-injuries.json`);
      const teamId = query.get('team_id');
      return json({ ...page, data: page.data.filter((injury) => !teamId || injury.team_id === teamId) });
    }
    case 'transactions': {
      if (!hasLeagueFile(`${league}-transactions`)) return json(empty);
      const page = fixture<{ data: { announced_at: string }[] }>(`league/${league}-transactions.json`);
      return json({ ...page, data: page.data.filter((move) => move.announced_at >= query.get('since')!) });
    }
    case 'teams':
      if (parts[4] === 'roster') return parts[3] === BILLS ? file('nfl-bills-roster') : json(empty);
      if (parts[4] === 'depth-chart' && parts[3] === BILLS) return file('nfl-bills-depth-chart');
      if (parts[4] === 'depth-chart' && parts[3] === ARSENAL) return file('epl-arsenal-depth-chart');
      return problem(404, 'not_found', 'No depth chart.');
    case 'players':
      if (parts.length === 3) {
        const found = /allen/i.test(query.get('search') ?? '');
        return found ? file('nfl-players-josh-allen') : json({ data: [], teams: [], ambiguous: false, next_cursor: null });
      }
      return file(parts[4] === 'stats' ? 'nfl-player-stats-josh-allen' : 'nfl-player-josh-allen');
    case 'seasons':
      if (league !== 'nba') return problem(404, 'not_found', `No ${parts[3]} ${parts[4]} season in ${league}.`);
      return query.get('stat') === 'points_per_game' ? file('nba-leaders-points-per-game') : json(empty);
    default:
      return problem(404, 'not_found', 'No such endpoint.');
  }
}

function hasLeagueFile(name: string): boolean {
  return existsSync(new URL(`../fixtures/league/${name}.json`, import.meta.url));
}

/**
 * The games list. The current week is the week of the league's latest game, and a game's live
 * state comes from its game read.
 */
function listGames(url: URL, league: string, games: Game[], teams: Team[], states: LiveState[]): Response {
  const query = url.searchParams;
  const date = query.get('date');
  const tz = query.get('tz') ?? 'America/New_York';
  const from = query.get('from');
  const to = query.get('to');
  const teamId = query.get('team_id');
  const week = query.get('week');
  let weekId = query.get('week_id');
  if (date && (from || to)) return problem(400, 'bad_request', 'Pass date or from and to, not both.');
  if (week || weekId) {
    if (!WEEK_LEAGUES.has(league)) return problem(400, 'bad_request', `${league} doesn't play in weeks, so week and week_id don't apply.`);
    if (date || from || to || (week && weekId)) return problem(400, 'bad_request', 'Pass week or week_id without date, from and to.');
    if (week) weekId = [...games].sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))[0]?.week_id ?? null;
  }
  const matched = games.filter((game) => {
    if (teamId && game.home_team_id !== teamId && game.away_team_id !== teamId) return false;
    if (week || weekId) return weekId !== null && game.week_id === weekId;
    if (date) return localParts(new Date(game.scheduled_at), tz).date === date;
    if (from && to) return game.scheduled_at >= new Date(from).toISOString() && game.scheduled_at < new Date(to).toISOString();
    return true;
  });
  const ids = new Set(matched.flatMap((game) => [game.home_team_id, game.away_team_id]));
  const gameIds = new Set(matched.map((game) => game.id));
  return json({
    data: matched,
    teams: teams.filter((team) => ids.has(team.id)),
    live_states: states.filter((state) => gameIds.has(state.game_id)),
    next_cursor: null,
  });
}

function listPlays(url: URL, sample: Sample | undefined, override: Play[] | undefined): Response {
  if (!sample) return missing();
  const page = fixture<{ data: Play[]; seq: number }>(`${sample.dir}/plays.json`);
  const plays = override ?? page.data;
  const limit = Number(url.searchParams.get('limit') ?? 500);
  const offset = Number(url.searchParams.get('cursor') ?? 0);
  const next = offset + limit < plays.length ? String(offset + limit) : null;
  return json({ data: plays.slice(offset, offset + limit), next_cursor: next, seq: page.seq });
}

function hasFile(sample: Sample, name: string): boolean {
  return existsSync(new URL(`../fixtures/${sample.dir}/${name}`, import.meta.url));
}

function listChanges(url: URL, gameId: string, sample: Sample | undefined, minSeq: number): Response {
  if (!sample || !hasFile(sample, 'changes.ndjson')) return json({ stream: `game:${gameId}`, data: [], head_seq: 0, min_seq: 0 });
  const changes = readFileSync(new URL(`../fixtures/${sample.dir}/changes.ndjson`, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Change);
  const head = changes.at(-1)!.seq;
  const afterSeq = Number(url.searchParams.get('after_seq'));
  const limit = Number(url.searchParams.get('limit') ?? 500);
  if (afterSeq > head) return problem(400, 'bad_request', `after_seq ${afterSeq} is beyond the stream's latest change, ${head}.`);
  if (afterSeq < minSeq - 1) {
    return problem(410, 'resync_required', `after_seq ${afterSeq} is older than the retained history. Fetch the game and continue from its seq.`, {
      min_seq: minSeq,
    });
  }
  const data = changes.filter((change) => change.seq > afterSeq).slice(0, limit);
  return json({ stream: `game:${gameId}`, data, head_seq: head, min_seq: minSeq });
}

function missing(): Response {
  return problem(404, 'not_found', 'No data for this game in the fixtures.');
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export function problem(
  status: number,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  const body = {
    type: `https://statpad.dev/docs/errors/${code}`,
    title: code.replace(/_/g, ' '),
    status,
    code,
    detail,
    request_id: 'req_test_0001',
    ...extra,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/problem+json', 'X-Request-Id': 'req_test_0001', ...headers },
  });
}

function withLimits(response: Response, remaining: number): Response {
  if (response.status === 401) return response;
  const headers = new Headers(response.headers);
  headers.set('RateLimit-Policy', '"allowance";q=500000;w=2592000');
  headers.set('RateLimit', `"allowance";r=${remaining};t=1723456`);
  if (!headers.has('X-Request-Id')) headers.set('X-Request-Id', 'req_test_0001');
  return new Response(response.body, { status: response.status, headers });
}
