import {
  type ChangeList,
  type GameDetail,
  type LiveState,
  type Play,
  type PlayGroup,
  StatpadError,
} from "@statpad/sdk";
import * as z from "zod/v4";

import type { CallContext } from "../context.js";
import { sportOf } from "../coverage.js";
import { fitCount, MAX_TOKENS, TARGET_TOKENS } from "../output.js";
import type { TeamIndex } from "../teams.js";
import { formatClock } from "../time.js";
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
  playerNames,
  playSchema,
  type PlayView,
  playView,
  seqSchema,
  teamRefSchema,
} from "./common.js";

/** listPlays' largest page. After the game read, two pages fit the request budget. */
const PLAYS_PAGE = 1_000;
const CHANGES_PAGE = 500;
const MAX_LIMIT = 50;
/** More at-bats than a 9-inning game has. A long extra-inning game can still trim to MAX_TOKENS. */
const MAX_DRIVES = 150;

/** Statuses after which a game gets no more drives or at-bats. */
const FINISHED = new Set<GameDetail["game"]["status"]>([
  "complete",
  "closed",
  "cancelled",
]);

const driveSchema = z.object({
  kind: z.string().describe("drive, at_bat or possession."),
  period: z.number(),
  period_half: z
    .string()
    .optional()
    .describe("top or bottom of the inning in baseball."),
  team: z.string().optional(),
  result: z.string().optional(),
  batter: z.string().optional(),
  pitcher: z
    .string()
    .optional()
    .describe("The pitcher on the mound when the at-bat ended."),
  rbi: z.number().optional(),
  outs: z
    .number()
    .optional()
    .describe("Outs in the half-inning when the at-bat ended."),
  hit_location: z
    .string()
    .optional()
    .describe(
      "Where the ball in play went, such as shortstop or left_center, whoever got the out.",
    ),
  home_run_distance: z
    .number()
    .optional()
    .describe(
      "How far a home run went, in feet, as the play text reports it. Not Statcast's measurement.",
    ),
  multi_out_play: z
    .string()
    .optional()
    .describe(
      "double_play or triple_play. When it is missing, the result doesn't say so, which doesn't mean only one out was made, so don't count double plays from it.",
    ),
  plays: z.number().optional(),
  yards: z.number().optional(),
  first_downs: z.number().optional(),
  points: z.number().optional(),
  duration: z.string().optional().describe("Time of possession, M:SS."),
  start_clock: z.string().optional(),
  start_yardline: z
    .number()
    .optional()
    .describe("0-100 from the offense's own goal line."),
  end_yardline: z.number().optional(),
});

const input = z
  .object({
    league: leagueArg,
    game_id: gameIdArg,
    mode: z
      .enum(["recent", "scoring", "drives"])
      .default("recent")
      .describe(
        "recent: the last plays. scoring: scoring plays only. drives: drives or at-bats with their result.",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_DRIVES)
      .optional()
      .describe(
        `How many plays, drives or at-bats to return, newest last: up to ${MAX_LIMIT} plays, or ${MAX_DRIVES} drives or at-bats. Default 10 recent plays, up to ${MAX_LIMIT} scoring plays, and as many drives or at-bats as fit the default response size.`,
      ),
    after_seq: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Only what changed after this seq, from an earlier result. Works with recent and scoring.",
      ),
  })
  .superRefine((args, issues) => {
    if (args.mode === "drives" && args.after_seq !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["after_seq"],
        message: "after_seq works with mode recent or scoring, not drives.",
      });
    }
    if (
      args.mode !== "drives" &&
      args.limit !== undefined &&
      args.limit > MAX_LIMIT
    ) {
      issues.addIssue({
        code: "custom",
        path: ["limit"],
        message: `limit is at most ${MAX_LIMIT} for plays. Only mode drives takes up to ${MAX_DRIVES}.`,
      });
    }
  });

type Args = z.output<typeof input>;

const output = outputSchema({
  league: z.string(),
  game_id: z.string(),
  mode: z.string(),
  status: z.string(),
  away: teamRefSchema,
  home: teamRefSchema,
  away_score: z.number().optional(),
  home_score: z.number().optional(),
  total_plays: z.number().optional().describe("Plays read from the game."),
  count: z
    .number()
    .optional()
    .describe("How many plays or drives matched, before limit and trimming."),
  plays: z.array(playSchema).optional(),
  drives: z.array(driveSchema).optional(),
  after_seq: z.number().optional(),
  head_seq: z.number().optional().describe("The stream's latest seq."),
  caught_up: z
    .boolean()
    .optional()
    .describe("True when seq has reached head_seq."),
  resync_required: z.boolean().optional(),
  live_state: liveStateSchema.optional(),
  seq: seqSchema,
});

type Output = z.output<typeof output>;

export const getPlays = defineTool({
  name: "get_plays",
  title: "Get plays",
  description:
    "Get a game's play-by-play. mode recent returns the last plays, 10 by default; scoring returns the scoring plays, up to 50; drives returns football drives with team, result, yards, points and time of possession, or baseball at-bats with batter, pitcher, result, runs batted in, where the ball went, home run distance and double or triple plays, and basketball, hockey and soccer have none. Each play has the period, clock, team, description and the score after it. The description names the players. Football plays also say what the snap was: how a pass ended, its depth and direction, a run's direction and gap, and shotgun, each left out when the text doesn't say or a penalty wiped out the play. Basketball plays give the kind of foul and turnover and whether a reviewed call stood, where the text says. Hockey plays give what a penalty was for, why play stopped and where a shot missed. Soccer's var_decision plays give whether the referee's decision stood and what stands after the review. In baseball every pitch is a play, so recent plays are mostly pitches; use scoring or drives to sum up a game. Every result has seq. To follow a live game, pass that seq back as after_seq to get only the plays and live-state changes since, then pass the new seq on the next call. If the stream no longer holds after_seq, the result has resync_required and a fresh seq from a new game read.",
  input,
  output,
  async run(args, ctx) {
    if (args.after_seq !== undefined)
      return changesSince(args, args.after_seq, ctx);
    if (args.mode === "drives") return drives(args, ctx);
    return plays(args, ctx);
  },
});

function header(args: Args, detail: GameDetail) {
  const { away, home } = gameTeams(detail);
  return {
    league: args.league,
    game_id: args.game_id,
    mode: args.mode,
    status: detail.game.status,
    away,
    home,
    away_score: detail.game.away_score ?? undefined,
    home_score: detail.game.home_score ?? undefined,
  };
}

async function plays(args: Args, ctx: CallContext): Promise<Output> {
  const path = { league: args.league, game_id: args.game_id };
  const page = (cursor?: string) =>
    ctx
      .request((signal) =>
        ctx.statpad.playByPlay.listPlays({
          path,
          query: { limit: PLAYS_PAGE, ...(cursor ? { cursor } : {}) },
          signal,
        }),
      )
      .then((r) => r.data);
  const [detail, first] = await Promise.all([
    getGame(ctx, args.league, args.game_id),
    page(),
  ]);
  let all = first.data;
  let cursor = first.next_cursor;
  if (cursor !== null) {
    const second = await page(cursor);
    all = all.concat(second.data);
    cursor = second.next_cursor;
  }

  const { index } = gameTeams(detail);
  const selected =
    args.mode === "scoring" ? all.filter((play) => play.is_scoring) : all;
  const limit = args.limit ?? (args.mode === "scoring" ? MAX_LIMIT : 10);
  const views = selected.slice(-limit).map((play) => playView(play, index));
  const base = {
    ...header(args, detail),
    total_plays: all.length,
    count: selected.length,
    seq: first.seq,
  };
  const build = (count: number) => ({
    ...base,
    plays: views.slice(views.length - count),
  });
  const kept = fitCount(
    views.length,
    args.limit === undefined ? TARGET_TOKENS : MAX_TOKENS,
    build,
  );
  const result: Output = build(kept);

  if (cursor !== null) {
    return {
      ...result,
      truncated: true,
      note: `This game has more than ${2 * PLAYS_PAGE} plays, and one call can read only the first ${2 * PLAYS_PAGE}, so these are not the latest plays. Use after_seq with the seq of a get_game result to follow the game from now on.`,
    };
  }
  if (kept < views.length) {
    return {
      ...result,
      truncated: true,
      hint: `Showing the last ${kept} plays to fit the response size. Ask for a smaller limit.`,
    };
  }
  if (views.length < selected.length) {
    return {
      ...result,
      hint: `Showing the last ${views.length} of ${selected.length} plays. Raise limit, up to ${MAX_LIMIT}, for more.`,
    };
  }
  return result;
}

async function drives(args: Args, ctx: CallContext): Promise<Output> {
  const path = { league: args.league, game_id: args.game_id };
  const baseball = sportOf(args.league) === "baseball";
  const [detail, groups, players] = await Promise.all([
    getGame(ctx, args.league, args.game_id),
    ctx
      .request((signal) =>
        ctx.statpad.playByPlay.listPlayGroups({
          path,
          query: { limit: 500 },
          signal,
        }),
      )
      .then((r) => r.data),
    baseball ? playerNames(ctx, args.league, args.game_id) : undefined,
  ]);
  const { index } = gameTeams(detail);
  const views = groups.data
    .slice(-(args.limit ?? groups.data.length))
    .map((group) => driveView(group, index, players));
  const base = {
    ...header(args, detail),
    count: groups.data.length,
    seq: groups.seq,
  };
  const build = (count: number) => ({
    ...base,
    drives: views.slice(views.length - count),
  });
  const kept = fitCount(
    views.length,
    args.limit === undefined ? TARGET_TOKENS : MAX_TOKENS,
    build,
  );
  const result: Output = build(kept);

  if (groups.data.length === 0) {
    return { ...result, note: noDrivesNote(args.league, detail.game.status) };
  }
  const noun = baseball ? "at-bats" : "drives";
  if (args.limit === undefined && kept < views.length) {
    return {
      ...result,
      truncated: true,
      hint: `Showing the last ${kept} of ${groups.data.length} ${noun}. Pass limit, up to ${MAX_DRIVES}, to read them all.`,
    };
  }
  if (kept < views.length || groups.next_cursor !== null) {
    return {
      ...result,
      truncated: true,
      hint: `Showing the last ${kept} ${noun} to fit the response size.`,
    };
  }
  return result;
}

function noDrivesNote(
  league: string,
  status: GameDetail["game"]["status"],
): string {
  switch (sportOf(league)) {
    case "football":
      if (FINISHED.has(status))
        return "Statpad has no drives for this game. Use mode recent or scoring for its plays.";
      return "This game has no drives yet. They appear once the first drive starts.";
    case "baseball":
      if (FINISHED.has(status))
        return "Statpad has no at-bats for this game. Use mode recent or scoring for its plays.";
      return "This game has no at-bats yet. They appear once the first batter comes up.";
    case "basketball":
      return "Basketball has no drives, so use mode recent or scoring for this game.";
    case "hockey":
      return "Hockey has no drives, so use mode recent or scoring for this game.";
    case "soccer":
      return "Soccer has no drives, so use mode recent or scoring for this match.";
    default:
      return "This game has no drives or at-bats. Use mode recent or scoring for its plays.";
  }
}

function driveView(
  group: PlayGroup,
  teams: TeamIndex,
  players: Map<string, string> | undefined,
): z.output<typeof driveSchema> {
  const drive = group.football;
  const atBat = group.baseball;
  const clock = (seconds: number | null | undefined) =>
    seconds === null || seconds === undefined
      ? undefined
      : formatClock(seconds);
  const player = (id: string | undefined) =>
    id === undefined ? undefined : (players?.get(id) ?? id);
  return {
    kind: group.kind,
    period: group.period,
    period_half: group.period_half ?? undefined,
    team: teams.name(group.team_id),
    result: group.result ?? undefined,
    batter: player(atBat?.batter_id),
    pitcher: player(atBat?.pitcher_id),
    rbi: atBat?.rbi,
    outs: atBat?.outs_after,
    ...atBatText(atBat),
    plays: drive?.play_count ?? undefined,
    yards: drive?.yards ?? undefined,
    first_downs: drive?.first_downs ?? undefined,
    points: drive?.points ?? undefined,
    duration: clock(drive?.duration_seconds),
    start_clock: clock(drive?.start_clock),
    start_yardline: drive?.start_yardline ?? undefined,
    end_yardline: drive?.end_yardline ?? undefined,
  };
}

/** What an at-bat's result says, in fields `@statpad/sdk` 0.4.0's types don't have yet. */
function atBatText(atBat: PlayGroup["baseball"]) {
  const said = (atBat ?? {}) as {
    hit_location?: string | null;
    home_run_distance?: number | null;
    multi_out_play?: string | null;
  };
  return {
    hit_location: said.hit_location ?? undefined,
    home_run_distance: said.home_run_distance ?? undefined,
    multi_out_play: said.multi_out_play ?? undefined,
  };
}

const RESYNC = Symbol("resync");

async function changesSince(
  args: Args,
  afterSeq: number,
  ctx: CallContext,
): Promise<Output> {
  const path = { league: args.league, game_id: args.game_id };
  const [detail, changes] = await Promise.all([
    getGame(ctx, args.league, args.game_id),
    ctx
      .request((signal) =>
        ctx.statpad.changes.listGameChanges({
          path,
          query: { after_seq: afterSeq, limit: CHANGES_PAGE },
          signal,
        }),
      )
      .then(
        (r) => r.data,
        (error: unknown) => {
          if (error instanceof StatpadError && error.code === "resync_required")
            return { resync: RESYNC, minSeq: error.minSeq } as const;
          throw error;
        },
      ),
  ]);
  const { index } = gameTeams(detail);

  if ("resync" in changes) {
    const players = hasRunners(detail.live_state)
      ? await playerNames(ctx, args.league, args.game_id)
      : undefined;
    return {
      ...header(args, detail),
      after_seq: afterSeq,
      resync_required: true,
      live_state: detail.live_state
        ? liveStateView(detail.live_state, index, players)
        : undefined,
      plays: [],
      seq: detail.seq,
      note: `The change stream no longer holds after_seq ${afterSeq}${changes.minSeq === undefined ? "" : `, because its history now starts at ${changes.minSeq}`}. This result is a fresh read of the game instead. Resync: treat what you held as stale, and continue with after_seq set to this seq.`,
    };
  }

  const limit = args.limit ?? 10;
  const runners = changes.data.some(
    (change) =>
      change.entity_type === "live_state" &&
      change.op === "upsert" &&
      hasRunners(change.payload as LiveState),
  );
  const players = runners
    ? await playerNames(ctx, args.league, args.game_id)
    : undefined;
  const build = (maxPlays: number) => {
    const collected = collect(
      changes,
      afterSeq,
      maxPlays,
      args.mode === "scoring",
      index,
    );
    return {
      ...header(args, detail),
      after_seq: afterSeq,
      head_seq: changes.head_seq,
      caught_up: collected.seq >= changes.head_seq,
      plays: collected.plays,
      live_state: collected.liveState
        ? liveStateView(collected.liveState, index, players)
        : undefined,
      seq: collected.seq,
    };
  };
  const kept = fitCount(
    limit,
    args.limit === undefined ? TARGET_TOKENS : MAX_TOKENS,
    build,
  );
  const result: Output = build(kept);
  if (!result.caught_up) {
    return {
      ...result,
      ...(kept < limit ? { truncated: true } : {}),
      hint: `More changes follow. Call again with after_seq ${result.seq}.`,
    };
  }
  return result;
}

/**
 * Walks the changes in seq order and keeps the play changes and the latest live state, up to
 * maxPlays plays. seq is the last change walked, so the next call resumes right after it and
 * never skips a play that didn't fit.
 */
function collect(
  changes: ChangeList,
  afterSeq: number,
  maxPlays: number,
  scoringOnly: boolean,
  teams: TeamIndex,
) {
  const plays: PlayView[] = [];
  let liveState: LiveState | undefined;
  let seq = afterSeq;
  for (const change of changes.data) {
    if (change.entity_type === "play") {
      if (change.op === "delete") {
        if (plays.length >= maxPlays) break;
        plays.push({ op: "delete", id: change.entity_id });
      } else {
        const play = change.payload as Play;
        if (!scoringOnly || play.is_scoring) {
          if (plays.length >= maxPlays) break;
          plays.push({ op: "upsert", id: play.id, ...playView(play, teams) });
        }
      }
    } else if (change.entity_type === "live_state" && change.op === "upsert") {
      liveState = change.payload as LiveState;
    }
    seq = change.seq;
  }
  return { plays, liveState, seq };
}
