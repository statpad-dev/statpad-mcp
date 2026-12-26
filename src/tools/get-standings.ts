import type { HockeyStanding, SoccerStanding, Standing, Standings } from '@statpad/sdk';
import * as z from 'zod/v4';

import { leagueLabel, STANDINGS_LEAGUES } from '../coverage.js';
import { dropNulls } from '../output.js';
import { defineTool, leagueArg, outputSchema } from './common.js';
import { unlessMissing } from './lookup.js';

const count = z.number().optional();

const row = z.object({
  rank: z.number().describe('Conference rank in nfl, nba and nhl, table position in soccer.'),
  team: z.string(),
  alias: z.string(),
  division: z.string().optional(),
  played: count,
  wins: z.number(),
  losses: z.number(),
  ties: count,
  draws: count,
  overtime_losses: count,
  points: count,
  win_percent: count,
  division_games_behind: count,
  goals_for: count,
  goals_against: count,
  goal_difference: count,
  regulation_wins: count,
});

const key = (text: string) => text.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-(conference|division)$/, '');

const filter = z.string().min(1).max(50).optional();

export const getStandings = defineTool({
  name: 'get_standings',
  title: 'Get standings',
  description: `Get a league's current regular-season standings: rank, record and points or games behind. Statpad has them for ${STANDINGS_LEAGUES.join(', ')}. nfl, nba and nhl come by conference, and conference and division narrow them. Conference rank isn't a playoff spot or a wild-card position.`,
  input: z.object({
    league: leagueArg,
    conference: filter.describe('afc or nfc in nfl; eastern or western in nba and nhl.'),
    division: filter.describe('Such as afc-east, atlantic or metropolitan.'),
  }),
  output: outputSchema({
    league: z.string(),
    season: z.number().optional().describe('The year the season starts.'),
    updated_at: z.string().optional(),
    groups: z.array(z.object({ name: z.string(), teams: z.array(row) })),
  }),
  async run({ league, conference, division }, ctx) {
    const query = { ...(conference ? { conference: key(conference) } : {}), ...(division ? { division: key(division) } : {}) };
    const response = await unlessMissing(ctx.request((signal) => ctx.statpad.leagues.getStandings({ path: { league }, query, signal })));
    if (!response) {
      const covered = STANDINGS_LEAGUES.includes(league);
      return {
        league,
        groups: [],
        note: covered
          ? `Statpad has no ${leagueLabel(league)} standings right now.`
          : `Statpad doesn't have ${leagueLabel(league)} standings. It has them for ${STANDINGS_LEAGUES.map(leagueLabel).join(', ')}.`,
      };
    }
    const { data } = response;
    return dropNulls({ league, season: data.year, updated_at: data.updated_at, groups: groupsOf(data, league) });
  },
});

function groupsOf(standings: Standings, league: string): { name: string; teams: z.output<typeof row>[] }[] {
  if (standings.table) return [{ name: leagueLabel(league), teams: standings.table.map(soccerRow) }];
  return [
    ...standings.conferences.map(({ name, entries }) => ({ name, teams: entries.map((entry) => recordRow(entry, league)) })),
    ...(standings.hockey_conferences ?? []).map(({ name, entries }) => ({ name, teams: entries.map(hockeyRow) })),
  ];
}

function recordRow(entry: Standing, league: string): z.output<typeof row> {
  return {
    rank: entry.seed,
    team: entry.name,
    alias: entry.alias,
    division: entry.division,
    wins: entry.wins,
    losses: entry.losses,
    ties: league === 'nba' ? undefined : entry.ties,
    win_percent: Math.round(entry.win_percent * 1000) / 1000,
    division_games_behind: entry.division_games_behind,
  };
}

function hockeyRow(entry: HockeyStanding): z.output<typeof row> {
  return {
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
  };
}

function soccerRow(entry: SoccerStanding): z.output<typeof row> {
  return {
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
  };
}
