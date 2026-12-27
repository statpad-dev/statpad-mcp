import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  currentSeason,
  DERIVED_TRANSACTION_LEAGUES,
  INJURY_LEAGUES,
  leagueLabel,
  LEAGUES,
  TRANSACTION_LEAGUES,
} from '../src/coverage.js';
import { INSTRUCTIONS } from '../src/server.js';
import { TOOLS } from '../src/tools/index.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

interface Operation {
  operationId: string;
  description?: string;
}

/** The API spec that the installed @statpad/sdk was generated from. */
const spec = JSON.parse(read('node_modules/@statpad/sdk/dist/openapi.json')) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, { properties: Record<string, { description: string }> }> };
};
const operations = Object.values(spec.paths).flatMap((path) => (path.get ? [path.get] : []));
const description = (id: string) => operations.find((operation) => operation.operationId === id)!.description!;

/** The leagues a passage names, by alias in backticks or by an abbreviation such as NFL. */
function named(text: string): string[] {
  const words = [...text.matchAll(/`([a-z0-9]+)`|\b([A-Z]{3,5})\b/g)].map((match) => (match[1] ?? match[2]!).toLowerCase());
  return [...new Set(words)].filter((word) => word in LEAGUES).sort();
}

/** Which tool reads each GET operation, or why none does. */
const READ_BY: Record<string, string> = {
  listLeagues: 'list_leagues',
  getStandings: 'get_standings',
  listGames: 'find_games',
  listWeeks: 'find_games',
  getGame: 'get_game',
  listPlays: 'get_plays',
  listPlayGroups: 'get_plays',
  listGameChanges: 'get_plays',
  getBoxScore: 'get_box_score',
  listGameRoster: 'get_roster',
  listTeams: 'find_teams',
  getTeam: 'find_teams',
  getTeamRoster: 'get_roster',
  getDepthChart: 'get_roster',
  listPlayers: 'get_player',
  getPlayer: 'get_player',
  listPlayerStats: 'get_player',
  listInjuries: 'get_injuries',
  listTransactions: 'get_transactions',
  listLeaders: 'get_leaders',
};
const NOT_FOR_AGENTS: Record<string, string> = {
  listChangedEntities: 'a sync feed of ids and versions, for clients that keep a copy of the data',
  listWebhookEndpoints: 'webhook management',
  getWebhookEndpoint: 'webhook management',
  listWebhookDeliveries: 'webhook management',
  getWebhookDelivery: 'webhook management',
};

describe('coverage against the API spec', () => {
  it('has a tool, or a reason for none, for every read', () => {
    expect(operations.map((operation) => operation.operationId).sort()).toEqual([...Object.keys(READ_BY), ...Object.keys(NOT_FOR_AGENTS)].sort());
    const names = new Set(TOOLS.map((tool) => tool.name));
    for (const tool of Object.values(READ_BY)) expect(names).toContain(tool);
  });

  it('lists the leagues with injuries', () => {
    expect([...INJURY_LEAGUES].sort()).toEqual(named(description('listInjuries')));
  });

  it('lists the leagues whose transactions are derived', () => {
    expect([...DERIVED_TRANSACTION_LEAGUES].sort()).toEqual(named(spec.components.schemas.Transaction!.properties.derived!.description));
  });
});

describe('what the server says it covers', () => {
  const lists: [string, string[]][] = [
    ['Injuries', INJURY_LEAGUES],
    ['Transactions', TRANSACTION_LEAGUES],
  ];

  it.each(lists)('names the same leagues for %s in the instructions, the README and the evals', (name, leagues) => {
    const labels = leagues.map(leagueLabel).join(', ');
    expect(INSTRUCTIONS).toContain(`${name}: ${leagues.join(', ')}.`);
    expect(read('README.md')).toContain(`| ${name} | ${labels} |`);
    expect(read('evals/questions.md')).toContain(`- ${name}: ${labels}.`);
  });

  it('leaves which leagues have standings to the API', () => {
    const tool = TOOLS.find(({ name }) => name === 'get_standings')!;
    expect(named(tool.description)).toEqual([]);
    expect(INSTRUCTIONS).toContain('Standings: get_standings takes any league and says so when it has none yet.');
    expect(read('README.md')).toContain('| Standings | Varies. The tool says so when a league has none yet |');
  });

  it('names every league in the README', () => {
    for (const { label } of Object.values(LEAGUES)) expect(read('README.md')).toContain(label);
  });

  it('documents every tool in the README', () => {
    for (const { name } of TOOLS) expect(read('README.md')).toContain(`| \`${name}\` |`);
  });
});

describe('currentSeason', () => {
  it.each([
    ['nfl', '2027-01-15', 2026],
    ['nba', '2026-10-20', 2026],
    ['epl', '2027-05-10', 2026],
    ['ligamx', '2026-07-05', 2026],
    ['mlb', '2027-04-01', 2027],
    ['nwsl', '2026-12-26', 2026],
  ])('%s on %s is %i', (league, date, season) => {
    expect(currentSeason(league, new Date(`${date}T12:00:00Z`))).toBe(season);
  });
});
