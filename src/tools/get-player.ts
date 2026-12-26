import type { Player, PlayerList, PlayerListing, PlayerSeasonStats, PlayerSeasonStatsList } from '@statpad/sdk';
import * as z from 'zod/v4';

import type { CallContext } from '../context.js';
import { leagueLabel } from '../coverage.js';
import { dropNulls, MAX_TOKENS } from '../output.js';
import { TeamIndex } from '../teams.js';
import { defineTool, leagueArg, outputSchema, seasonArg, seasonTypeArg, statLineSchema } from './common.js';
import { isGuid, nextOffset, notes, offsetArg, pageRows } from './lookup.js';

const MATCHES = 10;

const matchRow = z.object({
  id: z.string(),
  name: z.string(),
  position: z.string().optional(),
  team: z.string().optional(),
  match: z.string().optional().describe('exact, nickname, partial, or suggestion for a name that is only similar.'),
});

const seasonRow = z.object({
  season: z.number().describe('The year the season starts.'),
  season_type: z.string(),
  category: z.string(),
  team: z.string().optional().describe('Set when the line covers one team instead of the whole season.'),
  games: z.number(),
  stats: statLineSchema,
});

const output = outputSchema({
  league: z.string(),
  player: matchRow
    .omit({ match: true })
    .extend({
      birth_date: z.string().optional(),
      birth_place: z.string().optional(),
      height_in: z.number().optional(),
      weight_lb: z.number().optional(),
      bats: z.string().optional(),
      throws: z.string().optional(),
      college: z.string().optional(),
      rookie_year: z.number().optional(),
      draft: z.object({ year: z.number().optional(), round: z.number().optional(), pick: z.number().optional() }).optional(),
    })
    .optional(),
  season_stats: z.array(seasonRow).optional(),
  next_offset: nextOffset,
  matches: z.array(matchRow).optional().describe('Players the name may mean, when it is not clear which one.'),
  other_matches: z.array(matchRow).optional().describe('Others with a similar name. Check that player is who the user means.'),
});

type Output = z.output<typeof output>;

export const getPlayer = defineTool({
  name: 'get_player',
  title: 'Get a player',
  description:
    "Search a league's players by name, and get a player's team, position, profile and season stats. player is a name, part of one, a nickname, or an id. Add a team, position or jersey number to tell players apart, such as Allen BUF or Smith Eagles WR. When the name could mean several players, the result has matches instead: call again with an id. Stats are season totals and averages, one line per category. For one game's stats use get_box_score, and for rankings get_leaders.",
  input: z.object({
    league: leagueArg,
    player: z.string().min(2).max(100).describe('Such as mahomes, Allen BUF, SGA or a player id.'),
    season: seasonArg.describe('Only stats of the season that starts this year. Default every season Statpad has.'),
    season_type: seasonTypeArg.optional().describe('Only REG, the regular season, or PST, the postseason.'),
    offset: offsetArg,
  }),
  output,
  async run({ league, player: wanted, season, season_type, offset }, ctx) {
    const search = (text: string) =>
      ctx
        .request((signal) => ctx.statpad.players.listPlayers({ path: { league }, query: { search: text, limit: MATCHES }, signal }))
        .then((response) => response.data);

    if (isGuid(wanted)) {
      const [player, lines] = await readPlayer(ctx, league, wanted, season, season_type);
      const found = await search(player.full_name);
      return view(league, player, lines, found, found.data.find((entry) => entry.id === wanted), [], { season, offset });
    }

    const found = await search(wanted);
    const [first] = found.data;
    if (!first) {
      return {
        league,
        matches: [],
        note: `No ${leagueLabel(league)} player matches "${wanted}". Statpad knows the players on its rosters, depth charts and injury reports and in its stats. Check the spelling and the league.`,
      };
    }
    if (!isClear(found)) {
      const suggested = first.match === 'suggestion';
      return dropNulls({
        league,
        matches: found.data.map((entry) => matchView(entry, new TeamIndex(found.teams))),
        ...(found.next_cursor === null ? {} : { truncated: true }),
        hint: suggested
          ? `No player is named "${wanted}". These names are similar, so confirm the player before you use one.`
          : 'Call get_player again with the id of the one you mean, or ask the user which.',
        note: found.next_cursor === null ? undefined : 'More players match. Add a first name, team, position or jersey number.',
      });
    }
    const [player, lines] = await readPlayer(ctx, league, first.id, season, season_type);
    return view(league, player, lines, found, first, found.data.slice(1), { season, offset });
  },
});

/** Whether the first player found is the one meant: the only one, or the only one with that name. */
function isClear({ data, ambiguous }: PlayerList): boolean {
  const [first] = data;
  if (!first || first.match === 'suggestion') return false;
  if (data.length === 1 || !ambiguous) return true;
  const named = (entry: PlayerListing) => entry.match === 'exact' || entry.match === 'nickname';
  return named(first) && !named(data[1]!);
}

async function readPlayer(
  ctx: CallContext,
  league: string,
  id: string,
  season_year: number | undefined,
  season_type: PlayerSeasonStats['season_type'] | undefined,
): Promise<[Player, PlayerSeasonStatsList]> {
  const path = { league, player_id: id };
  const query = { limit: 500, ...(season_year ? { season_year } : {}), ...(season_type ? { season_type } : {}) };
  const [profile, stats] = await Promise.all([
    ctx.request((signal) => ctx.statpad.players.getPlayer({ path, signal })),
    ctx.request((signal) => ctx.statpad.players.listPlayerStats({ path, query, signal })),
  ]);
  return [profile.data.player, stats.data];
}

function matchView(entry: PlayerListing, teams: TeamIndex): z.output<typeof matchRow> {
  return {
    id: entry.id,
    name: entry.full_name,
    position: entry.primary_position ?? undefined,
    team: teams.name(entry.team_id),
    match: entry.match ?? undefined,
  };
}

function view(
  league: string,
  player: Player,
  lines: PlayerSeasonStatsList,
  found: PlayerList,
  listing: PlayerListing | undefined,
  others: PlayerListing[],
  asked: { season: number | undefined; offset: number },
): Output {
  const teams = new TeamIndex(found.teams);
  const profile = {
    birth_date: player.birth_date,
    birth_place: player.birth_place,
    height_in: player.height_in,
    weight_lb: player.weight_lb,
    bats: player.bats,
    throws: player.throws,
    college: player.college,
    rookie_year: player.rookie_year,
    draft: player.draft && { year: player.draft.year, round: player.draft.round, pick: player.draft.pick },
  };
  const base = {
    league,
    player: { id: player.id, name: player.full_name, position: player.primary_position, team: teams.name(listing?.team_id), ...profile },
    other_matches: others.length > 0 ? others.slice(0, 5).map((entry) => matchView(entry, teams)) : undefined,
  };
  const rows = lines.data.map((line) => ({
    season: line.season_year,
    season_type: line.season_type,
    category: line.category,
    team: line.team_id ? (teams.name(line.team_id) ?? line.team_id) : undefined,
    games: line.games,
    stats: line.stats,
  }));
  const result = pageRows(rows, { offset: asked.offset, tokens: MAX_TOKENS, narrow: 'pass season or season_type' }, (season_stats) => dropNulls({ ...base, season_stats }) as Output);
  return {
    ...result,
    ...(result.next_offset === undefined && lines.next_cursor !== null ? { truncated: true, hint: 'These are the newest seasons. Pass season or season_type for the others.' } : {}),
    note: notes(
      result.note,
      !listing?.team_id && 'Statpad has this player on no current roster in the league.',
      rows.length === 0 && `Statpad has no season stats for this player${asked.season ? ` in ${asked.season}` : ''}.`,
      Object.values(profile).every((value) => value === null || value === undefined) &&
        "Statpad doesn't have this player's birth date, height, weight, college or draft.",
    ),
  };
}
