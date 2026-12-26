import * as z from 'zod/v4';

import { dropNulls } from '../output.js';
import {
  defineTool,
  gameIdArg,
  gameTeams,
  getGame,
  hasRunners,
  leagueArg,
  liveStateSchema,
  liveStateView,
  outputSchema,
  phaseView,
  playerNames,
  seqSchema,
  teamRefSchema,
} from './common.js';

export const getGameTool = defineTool({
  name: 'get_game',
  title: 'Get a game',
  description:
    "Get one game's status, score and live situation: period, clock, possession and the sport's details, such as down and distance in football, timeouts and fouls in basketball, the shootout score in hockey, the minute and red cards in soccer, or the count, outs and runners on base in baseball, where the period is the inning and period_half says top or bottom. live_state.updated_at says how fresh it is. phase says how to show the game: pregame, live, final, or off for one postponed, suspended or cancelled. started says whether play has begun, so it tells a game called off partway from one that never began; for a delayed or called-off game, false means no sign of play, not proof there was none. Also returns the teams, the venue, started_at and ended_at once play starts and ends, weather for a game at an outdoor US venue in the NFL, college football, MLB, MLS or the NWSL (the National Weather Service forecast for the hour of the scheduled start, set about 24 hours before and kept as it stood once the game starts, so it isn't observed weather), and seq, the game's change-stream position, which get_plays takes as after_seq. period_scores is the score by period, left out for a game that has none.",
  input: z.object({ league: leagueArg, game_id: gameIdArg }),
  output: outputSchema({
    league: z.string(),
    game_id: z.string(),
    status: z.string(),
    phase: z.string().optional(),
    started: z.boolean().optional(),
    scheduled_at: z.string(),
    started_at: z.string().optional(),
    ended_at: z.string().optional(),
    title: z.string().optional(),
    game_type: z.string(),
    neutral_site: z.boolean(),
    away: teamRefSchema,
    home: teamRefSchema,
    away_score: z.number().optional(),
    home_score: z.number().optional(),
    venue: z.object({ name: z.string(), city: z.string().optional(), state: z.string().optional(), country: z.string().optional() }).optional(),
    weather: z
      .object({
        conditions: z.string(),
        temperature_f: z.number(),
        temperature_c: z.number(),
        wind_speed_mph: z.number(),
        wind_direction: z.string().optional(),
        precipitation_chance: z.number().optional().describe('Percent.'),
        relative_humidity: z.number().optional().describe('Percent.'),
        forecast_for: z.string().describe('The start of the forecast hour.'),
        issued_at: z.string().describe('When the National Weather Service issued the forecast.'),
      })
      .optional(),
    live_state: liveStateSchema.optional(),
    period_scores: z
      .array(z.object({ team: z.string(), period: z.number(), period_type: z.string(), points: z.number() }))
      .optional(),
    seq: seqSchema,
  }),
  async run({ league, game_id }, ctx) {
    const detail = await getGame(ctx, league, game_id);
    const { game, venue } = detail;
    const { index, away, home } = gameTeams(detail);
    const players = hasRunners(detail.live_state) ? await playerNames(ctx, league, game_id) : undefined;
    return dropNulls({
      league,
      game_id,
      status: game.status,
      ...phaseView(game),
      scheduled_at: game.scheduled_at,
      started_at: game.started_at ?? undefined,
      ended_at: game.ended_at ?? undefined,
      title: game.title ?? undefined,
      game_type: game.game_type,
      neutral_site: game.neutral_site,
      away,
      home,
      away_score: game.away_score ?? undefined,
      home_score: game.home_score ?? undefined,
      venue: venue
        ? dropNulls({ name: venue.name, city: venue.city ?? undefined, state: venue.state ?? undefined, country: venue.country ?? undefined })
        : undefined,
      weather: weatherView(game),
      live_state: detail.live_state ? liveStateView(detail.live_state, index, players) : undefined,
      period_scores:
        detail.period_scores.length > 0
          ? detail.period_scores.map((score) => ({
              team: index.name(score.team_id) ?? score.team_id,
              period: score.period,
              period_type: score.period_type,
              points: score.points,
            }))
          : undefined,
      seq: detail.seq,
    });
  },
});

interface GameWeather {
  forecast_for: string;
  issued_at: string;
  temperature_f: number;
  temperature_c: number;
  wind_speed_mph: number;
  wind_direction: string | null;
  precipitation_chance: number | null;
  relative_humidity: number | null;
  conditions: string;
}

/** The game's weather forecast, which `@statpad/sdk` 0.1.3's types don't have yet. */
function weatherView(game: object) {
  const weather = (game as { weather?: GameWeather | null }).weather;
  if (!weather) return undefined;
  return dropNulls({
    conditions: weather.conditions,
    temperature_f: weather.temperature_f,
    temperature_c: weather.temperature_c,
    wind_speed_mph: weather.wind_speed_mph,
    wind_direction: weather.wind_direction ?? undefined,
    precipitation_chance: weather.precipitation_chance ?? undefined,
    relative_humidity: weather.relative_humidity ?? undefined,
    forecast_for: weather.forecast_for,
    issued_at: weather.issued_at,
  });
}
