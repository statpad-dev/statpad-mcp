import type { HockeyStanding, SoccerStanding, Standing, Standings } from '@statpad/sdk';
import * as z from 'zod/v4';

import { type CallContext, ToolInputError } from '../context.js';
import { leagueLabel, sportOf } from '../coverage.js';
import { dropNulls, TARGET_TOKENS } from '../output.js';
import type { TeamIndex } from '../teams.js';
import { fold } from '../text.js';
import { defineTool, leagueArg, outputSchema } from './common.js';
import { nextOffset, notes, offsetArg, pageRows, teamIndex, unlessMissing } from './lookup.js';

const count = z.number().optional();

const row = z.object({
  rank: z.number().describe('Place in the conference, or in the whole league when it is one table. A division filter leaves it as it is.'),
  team: z.string(),
  alias: z.string(),
  team_id: z.string().optional().describe("Set when another team has the same name and Statpad's team list, which tells them apart, couldn't be read."),
  division: z.string().optional(),
  played: count,
  wins: z.number(),
  losses: z.number(),
  ties: count,
  draws: count,
  overtime_losses: count,
  points: count,
  win_percent: count,
  conference_wins: count,
  conference_losses: count,
  division_games_behind: count,
  goals_for: count,
  goals_against: count,
  goal_difference: count,
  regulation_wins: count,
});

type Row = z.output<typeof row>;

const filter = z.string().min(1).max(50).optional();

export const getStandings = defineTool({
  name: 'get_standings',
  title: 'Get standings',
  description:
    "Get a league's regular-season standings: each team's rank and record, with points or games behind where the league uses them. A league that ranks its conferences separately comes as one group per conference, and conference and division narrow it. Any other league is one table. A league with no standings yet returns no groups and a note that says so. Rank isn't a playoff spot or a wild-card position.",
  input: z.object({
    league: leagueArg,
    conference: filter.describe('Only this conference, by name, such as AFC, Eastern or Big Ten.'),
    division: filter.describe('Only this division, by name, such as AFC East or Metropolitan.'),
    offset: offsetArg.describe('Groups to skip: next_offset from the previous result.'),
  }),
  output: outputSchema({
    league: z.string(),
    season: z.number().optional().describe('The year the season starts.'),
    tournament: z.string().optional().describe('Which tournament of the season the table is for, in a league that plays more than one.'),
    updated_at: z.string().optional(),
    groups: z.array(z.object({ name: z.string(), teams: z.array(row) })),
    conferences: z.array(z.string()).optional().describe('Every conference in the standings, when groups holds only some of them.'),
    next_offset: nextOffset,
  }),
  async run({ league, conference, division, offset }, ctx) {
    const response = await unlessMissing(ctx.request((signal) => ctx.statpad.leagues.getStandings({ path: { league }, signal })));
    const all = response ? groupsOf(response.data, league) : [];
    if (!response || all.length === 0) return { league, groups: [], note: noStandings(league) };

    const { groups, note } = narrow(all, league, conference, division);
    const shared = sharedNames(all);
    const names = shared.size > 0 ? await fullNames(ctx, league) : undefined;
    const named = ({ id, row }: GroupTeam): Row => {
      const team = names?.name(id);
      if (team) return { ...row, team };
      return shared.has(row.team) ? { ...row, team_id: id } : row;
    };
    const { year, updated_at, tournament }: StandingsLayouts = response.data;
    const page = pageRows(groups, { offset, tokens: TARGET_TOKENS, narrow: 'pass one of conferences as conference' }, (shown) => ({
      league,
      season: year,
      tournament,
      updated_at,
      groups: shown.map(({ name, teams }) => ({ name, teams: teams.map(named) })),
      conferences: shown.length < groups.length ? groups.map(({ name }) => name) : undefined,
    }));
    const unnamed = page.groups.some(({ teams }) => teams.some(({ team_id }) => team_id !== undefined));
    return dropNulls({
      ...page,
      note: notes(page.note, note, unnamed && "Teams with a team_id share their name with another team, and Statpad's team list couldn't be read to say which school each is. Call find_teams with the alias, and match the id, before you name one."),
    });
  },
});

interface ConferenceTableEntry {
  team_id: string;
  alias: string;
  name: string;
  rank: number;
  wins: number;
  losses: number;
  win_percent: number;
  conference_wins: number;
  conference_losses: number;
}

interface Conference<T> {
  key: string;
  name: string;
  entries: T[];
}

/** Every layout the API answers with, one per response, including those `@statpad/sdk` 0.4.0's types don't have. */
interface StandingsLayouts extends Standings {
  tournament?: string;
  soccer_conferences?: Conference<SoccerStanding>[];
  conference_tables?: Conference<ConferenceTableEntry>[];
}

interface GroupTeam {
  id: string;
  division?: { key: string; name: string };
  row: Row;
}

interface Group {
  /** Missing for a table of the whole league. */
  key?: string;
  name: string;
  teams: GroupTeam[];
}

function groupsOf(standings: StandingsLayouts, league: string): Group[] {
  const groups = <T>(conferences: Conference<T>[] | undefined, team: (entry: T) => GroupTeam): Group[] =>
    (conferences ?? []).map(({ key, name, entries }) => ({ key, name, teams: entries.map(team) }));
  return [
    ...(standings.table?.length ? [{ name: leagueLabel(league), teams: standings.table.map(soccerTeam) }] : []),
    ...groups(standings.conferences, (entry) => recordTeam(entry, league)),
    ...groups(standings.hockey_conferences, hockeyTeam),
    ...groups(standings.soccer_conferences, soccerTeam),
    ...groups(standings.conference_tables, conferenceTeam),
  ];
}

function noStandings(league: string): string {
  return `Statpad has no ${leagueLabel(league)} standings yet. Tell the user that instead of giving a table from memory. It doesn't mean that no games have been played, and find_games returns the ones Statpad has. Some leagues have no table until the first games of a new season count.`;
}

/** The groups and teams the filters leave. A filter the league has no use for is ignored, and the note says so. */
function narrow(all: Group[], league: string, conference?: string, division?: string): { groups: Group[]; note?: string | undefined } {
  let groups = all;
  const unused: string[] = [];
  if (conference !== undefined) {
    const conferences = all.flatMap(({ key, name }) => (key === undefined ? [] : [{ key, name }]));
    if (conferences.length === 0) unused.push('conferences');
    else {
      const { key } = pick(conferences, conference, 'conference', league);
      groups = all.filter((group) => group.key === key);
    }
  }
  if (division !== undefined) {
    const divisions = new Map(groups.flatMap(({ teams }) => teams.flatMap((team) => (team.division ? [[team.division.key, team.division] as const] : []))));
    if (divisions.size === 0) unused.push('divisions');
    else {
      const { key } = pick([...divisions.values()], division, 'division', league);
      groups = groups.map((group) => ({ ...group, teams: group.teams.filter((team) => team.division?.key === key) })).filter(({ teams }) => teams.length > 0);
    }
  }
  return { groups, note: unused.length > 0 ? `${leagueLabel(league)} standings aren't split into ${unused.join(' or ')}, so that filter was ignored.` : undefined };
}

/** What people call a conference when it isn't its name or the start of it. */
const SPOKEN: Record<string, string> = {
  sec: 'southeastern',
  acc: 'atlantic-coast',
  aac: 'american',
  mac: 'mid-american',
  mwc: 'mountain-west',
  wcc: 'west-coast',
  mvc: 'missouri-valley',
  caa: 'coastal-athletic-association',
  swac: 'southwestern-athletic',
  meac: 'mid-eastern-athletic',
  cusa: 'conference-usa',
  'c-usa': 'conference-usa',
  'a-10': 'atlantic-10',
  'big-10': 'big-ten',
  independents: 'fbs-independents',
};

const slug = (text: string) => fold(text).replace(/[\s_]+/g, '-').replace(/-(conference|division)$/, '');

function pick<T extends { key: string; name: string }>(options: T[], text: string, kind: 'conference' | 'division', league: string): T {
  const wanted = slug(text);
  const exact = options.find(({ key, name }) => key === wanted || slug(name) === wanted || key === SPOKEN[wanted]);
  if (exact) return exact;
  const starts = options.filter(({ key }) => key.startsWith(wanted));
  if (starts.length === 1) return starts[0]!;
  throw new ToolInputError(`"${text}" isn't one ${kind} in these ${leagueLabel(league)} standings. Pass one of ${kind}s.`, { [`${kind}s`]: options.map(({ name }) => name) });
}

/** The names that more than one team in the standings has, as the Tigers do in college leagues. */
function sharedNames(groups: Group[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { row } of groups.flatMap(({ teams }) => teams)) (seen.has(row.team) ? shared : seen).add(row.team);
  return shared;
}

/**
 * The league's teams, whose names have the school or city. The standings are already read, so they
 * are returned without the names when this fails or the call runs out of time.
 */
async function fullNames(ctx: CallContext, league: string): Promise<TeamIndex | undefined> {
  try {
    return await teamIndex(ctx, league);
  } catch (error) {
    if (ctx.signal.aborted && !ctx.timedOut) throw error;
    return undefined;
  }
}

const percent = (fraction: number) => Math.round(fraction * 1000) / 1000;

function recordTeam(entry: Standing, league: string): GroupTeam {
  return {
    id: entry.team_id,
    division: { key: entry.division_key, name: entry.division },
    row: {
      rank: entry.seed,
      team: entry.name,
      alias: entry.alias,
      division: entry.division,
      wins: entry.wins,
      losses: entry.losses,
      ties: sportOf(league) === 'football' || entry.ties > 0 ? entry.ties : undefined,
      win_percent: percent(entry.win_percent),
      division_games_behind: entry.division_games_behind,
    },
  };
}

function hockeyTeam(entry: HockeyStanding): GroupTeam {
  return {
    id: entry.team_id,
    division: { key: entry.division_key, name: entry.division },
    row: {
      rank: entry.seed,
      team: entry.name,
      alias: entry.alias,
      division: entry.division,
      played: entry.games_played,
      wins: entry.wins,
      losses: entry.losses,
      overtime_losses: entry.overtime_losses,
      points: entry.points,
      goal_difference: entry.goal_difference,
      regulation_wins: entry.regulation_wins,
    },
  };
}

function soccerTeam(entry: SoccerStanding): GroupTeam {
  return {
    id: entry.team_id,
    row: {
      rank: entry.rank,
      team: entry.name,
      alias: entry.alias,
      played: entry.games_played,
      wins: entry.wins,
      draws: entry.draws,
      losses: entry.losses,
      goals_for: entry.goals_for,
      goals_against: entry.goals_against,
      goal_difference: entry.goal_difference,
      points: entry.points,
    },
  };
}

function conferenceTeam(entry: ConferenceTableEntry): GroupTeam {
  return {
    id: entry.team_id,
    row: {
      rank: entry.rank,
      team: entry.name,
      alias: entry.alias,
      wins: entry.wins,
      losses: entry.losses,
      win_percent: percent(entry.win_percent),
      conference_wins: entry.conference_wins,
      conference_losses: entry.conference_losses,
    },
  };
}
