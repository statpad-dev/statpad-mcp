import { StatpadError, type Team } from '@statpad/sdk';
import * as z from 'zod/v4';

import { type CallContext, REQUEST_BUDGET, ToolInputError } from '../context.js';
import { fitCount } from '../output.js';
import { isExactMatch, rankTeams, TeamIndex, type TeamRef, teamRef } from '../teams.js';
import { fold } from '../text.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEAMS_PAGE = 500;
const TEAMS_TTL_MS = 60 * 60 * 1000;

export const isGuid = (text: string): boolean => GUID.test(text);

export interface LeagueTeams {
  teams: Team[];
  /** False when the call ran out of requests before the last page. */
  complete: boolean;
}

/** Complete team lists by league. They don't depend on the key, so every call shares them. */
const teamsByLeague = new Map<string, { teams: Team[]; at: number }>();

export function forgetTeams(): void {
  teamsByLeague.clear();
}

/** Reads the league's teams, leaving `reserve` of the call's requests unsent. */
export async function listTeams(ctx: CallContext, league: string, reserve = 0): Promise<LeagueTeams> {
  const teams: Team[] = [];
  let cursor: string | undefined;
  do {
    const query = { limit: TEAMS_PAGE, ...(cursor ? { cursor } : {}) };
    const { data } = await ctx.request((signal) => ctx.statpad.teams.listTeams({ path: { league }, query, signal }));
    teams.push(...data.data);
    cursor = data.next_cursor ?? undefined;
  } while (cursor && ctx.requests + reserve < REQUEST_BUDGET);
  if (!cursor) teamsByLeague.set(league, { teams, at: Date.now() });
  return { teams, complete: !cursor };
}

/**
 * The league's teams from memory, or read as listTeams does. Only for a call that also reads the
 * league with the caller's key, which is what checks that the key may.
 */
export async function leagueTeams(ctx: CallContext, league: string, reserve = 0): Promise<LeagueTeams> {
  const known = teamsByLeague.get(league);
  if (known && Date.now() - known.at < TEAMS_TTL_MS) return { teams: known.teams, complete: true };
  return listTeams(ctx, league, reserve);
}

export async function teamIndex(ctx: CallContext, league: string): Promise<TeamIndex> {
  return new TeamIndex((await leagueTeams(ctx, league)).teams);
}

export type TeamMatch = { id: string } & Partial<TeamRef>;

/**
 * A team id passes through. A name is looked up in the league's teams, leaving `reserve` requests.
 * From part of the list, a nickname alone doesn't count, because an unread team may share it.
 */
export async function resolveTeam(ctx: CallContext, league: string, team: string, reserve = 1): Promise<TeamMatch> {
  if (isGuid(team)) return { id: team };
  const { teams, complete } = await leagueTeams(ctx, league, reserve);
  const matches = rankTeams(teams, team);
  const exact = matches.filter((candidate) => isExactMatch(candidate, team) && (complete || fold(candidate.name) !== fold(team)));
  if (exact.length === 1) return teamRef(exact[0]!);
  if (!complete) {
    throw new ToolInputError(`${league} has too many teams to look up "${team}" within this call. Call find_teams for its id, and pass the id as team.`);
  }
  if (matches.length === 1) return teamRef(matches[0]!);
  if (matches.length === 0) {
    throw new ToolInputError(`No team in ${league} matches "${team}". Call find_teams to see the league's teams.`);
  }
  throw new ToolInputError(`"${team}" matches more than one team in ${league}. Pass one of these ids as team.`, {
    candidates: matches.slice(0, 10).map(teamRef),
  });
}

/** Resolves to undefined when Statpad answers 404, which for some reads means it has no such data. */
export async function unlessMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof StatpadError && error.status === 404) return undefined;
    throw error;
  }
}

export const teamArg = z.string().min(1).max(100).optional();

export const offsetArg = z.number().int().min(0).default(0).describe('Rows to skip: next_offset from the previous result.');

export const nextOffset = z.number().optional().describe('Pass as offset for the next rows. Missing on the last page.');

export const cursorArg = z.string().min(1).max(1000).optional().describe('next_cursor from the previous result, with the same other arguments.');

export const nextCursor = z.string().optional().describe('Pass as cursor to read on. Missing at the end.');

/** The rows from offset that fit, with how to read the rest. `build` makes the result for some rows. */
export function pageRows<T, R extends object>(
  rows: readonly T[],
  options: { offset: number; limit?: number; tokens: number; narrow?: string },
  build: (rows: T[]) => R,
): R & { truncated?: boolean; next_offset?: number; hint?: string; note?: string } {
  const { offset, limit, tokens, narrow } = options;
  const page = rows.slice(offset, limit === undefined ? undefined : offset + limit);
  const kept = Math.max(fitCount(page.length, tokens, (count) => build(page.slice(0, count))), Math.min(page.length, 1));
  const result = build(page.slice(0, kept));
  const next = offset + kept;
  if (rows.length > 0 && page.length === 0) return { ...result, note: `offset ${offset} is past the last row. There are ${rows.length}.` };
  if (next >= rows.length) return result;
  return {
    ...result,
    ...(kept < page.length ? { truncated: true } : {}),
    next_offset: next,
    hint: `Showing ${offset + 1} to ${next} of ${rows.length}. Pass offset ${next} for more${narrow ? `, or ${narrow}` : ''}.`,
  };
}

/** Joins the sentences that apply into one note. */
export function notes(...parts: (string | false | undefined)[]): string | undefined {
  return parts.filter(Boolean).join(' ') || undefined;
}
