# @statpad/mcp

[![CI](https://github.com/statpad-dev/statpad-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/statpad-dev/statpad-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An MCP server that lets AI agents read [Statpad](https://statpad.dev), a live sports data API. Connect it to Claude, Cursor or any MCP client, and the agent can look up schedules, live scores and game situations, play-by-play, box scores, standings, rosters, injuries, transactions, players and season leaders for the leagues on your plan.

It only reads data. Run it on your computer over stdio with Node.js 20 or later, or connect to the hosted server at `https://mcp.statpad.dev/mcp`, which serves the same tools with nothing to install.

## Get a key

Create an API key on the Keys page of [your Statpad account](https://app.statpad.dev). Create a new key for the MCP server instead of reusing one from an app. Every key on an account shares one request rate and one monthly allowance, so an agent that makes many calls slows down your production apps too. A key of its own lets you see its usage on the Keys page, and revoke it without touching anything else.

## Set it up

Each client below starts the server with `npx`, which downloads the package the first time. Replace `sporty_...` with your key.

### Claude Code

```sh
claude mcp add statpad -e STATPAD_API_KEY=sporty_... -- npx -y @statpad/mcp
```

### Claude Desktop

Open Settings, then Developer, then Edit Config, and add the server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "statpad": {
      "command": "npx",
      "args": ["-y", "@statpad/mcp"],
      "env": { "STATPAD_API_KEY": "sporty_..." }
    }
  }
}
```

Restart Claude Desktop after you save the file.

### Cursor

Add the server to `~/.cursor/mcp.json` for every project, or to `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "statpad": {
      "command": "npx",
      "args": ["-y", "@statpad/mcp"],
      "env": { "STATPAD_API_KEY": "sporty_..." }
    }
  }
}
```

Don't commit a project's `.cursor/mcp.json` with a key in it.

### Other clients

Any client that launches stdio servers works. The command is `npx -y @statpad/mcp`, and the server reads its key from the `STATPAD_API_KEY` environment variable. On Windows, a client that can't find `npx` may need the command `cmd` with the arguments `/c npx -y @statpad/mcp`.

The server checks the key's format when it starts. If `STATPAD_API_KEY` is missing or isn't shaped like a Statpad key, the server prints why and exits, and your client shows it as failed to start.

## Use the hosted server

The hosted server at `https://mcp.statpad.dev/mcp` speaks MCP over Streamable HTTP and serves the same tools as the package. Connect it either by signing in to Statpad, for apps that add a server by URL such as Claude and ChatGPT, or by sending your key in the `Authorization` header as `Bearer sporty_...`. A request without either gets no data, and every tool call counts against your plan like any other request.

### Claude and ChatGPT

In Claude, open **Settings → Connectors → Add custom connector**, name it Statpad and enter `https://mcp.statpad.dev/mcp`. In ChatGPT, open **Plugins**, select the plus button, then **Add custom MCP server** with the same URL and OAuth authentication, on the plans OpenAI lists in [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). Sign in to Statpad when the app asks, with the account that holds your plan if you have one. Claude can also answer sports questions from its own built-in scores, so say "use Statpad" in your prompt.

If you don't have a Statpad account yet, signing in creates one on the Free plan. The hosted server then keeps a key for your account, the MCP connector key, which the app never sees. It shares your plan's limits and doesn't count toward your plan's keys, and the Keys page shows when it was last used. To disconnect, remove the connector in the app.

### Claude Code

Set `STATPAD_API_KEY` in your shell first, so the key doesn't land in your shell history. Claude Code stores the header in its own configuration.

```sh
claude mcp add --transport http statpad https://mcp.statpad.dev/mcp --header "Authorization: Bearer $STATPAD_API_KEY"
```

### Cursor

Add the server to `~/.cursor/mcp.json`. Cursor reads `${env:STATPAD_API_KEY}` from your environment, so the key stays out of the file:

```json
{
  "mcpServers": {
    "statpad": {
      "url": "https://mcp.statpad.dev/mcp",
      "headers": { "Authorization": "Bearer ${env:STATPAD_API_KEY}" }
    }
  }
}
```

### VS Code

Add the server to `~/.copilot/mcp-config.json` for every workspace, or to `.mcp.json` at a workspace root to share it, or run **MCP: Add Server** and choose **Copilot Global**. VS Code reads `${STATPAD_API_KEY}` from the environment of the machine that runs Copilot, so the key stays out of the file:

```json
{
  "mcpServers": {
    "statpad": {
      "type": "http",
      "url": "https://mcp.statpad.dev/mcp",
      "headers": { "Authorization": "Bearer ${STATPAD_API_KEY}" },
      "tools": ["*"]
    }
  }
}
```

### Other clients

Any client that supports Streamable HTTP and custom headers works with the URL and the `Authorization` header above. Never put the key in the URL: the server refuses a request that carries a key in its query string, because URLs end up in logs.

## Tools

| Tool | What it returns |
| --- | --- |
| `list_leagues` | The leagues your key can read, with each league's alias, name, sport and level. |
| `find_teams` | Teams in one league and their ids, matched by name, city or abbreviation, ignoring case and accents. |
| `find_games` | One league's games for a day, a time range of up to 31 days, an NFL or college football week, or the games live right now, with ids, status, start time, teams and scores, and the period and clock of a game in progress. It can narrow to one team. |
| `get_game` | One game's status, score and live situation, such as period, clock, possession, down and distance, or the count, outs and runners on base, with the time Statpad last updated it, and the weather forecast for a game at an outdoor US venue. |
| `get_box_score` | One game's score by period, team totals and player stat lines, filtered by team, player or category. |
| `get_plays` | The latest plays, the scoring plays, or the drives or at-bats, and what changed since an earlier call. |
| `get_standings` | A league's regular-season standings, by conference and division where it has them, or as one table. |
| `get_roster` | A team's roster today or on an earlier day, its depth chart, or the players in one game, with starters where the league marks them. |
| `get_injuries` | Open injuries in a league, on a team or for a player, with status, injury and expected return where known. |
| `get_transactions` | Signings, releases, trades and other roster moves, and college football transfer portal moves, newest first, for a league, team or player. |
| `get_player` | A player found by name, with their team, position and season stats. |
| `get_leaders` | A league's or a team's players ranked by a season stat. |

A long list comes in pages: the result has `next_offset` or `next_cursor`, and the agent passes it back as `offset` or `cursor`.

Statpad covers the NFL, NBA, WNBA (in its offseason until May 2027), MLB (in its offseason until spring training in February 2027), NHL, NCAA football and men's basketball, the Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, the Champions League, the Europa League, Liga MX, MLS and the NWSL (in its offseason until February 2027). `list_leagues` returns the leagues your plan includes, and the agent checks it instead of assuming.

Ask questions in your own words, such as "What's the score of the Bills game?", "Who led the Vikings in receiving on Sunday?", "Where are the Lakers in the standings?" or "Who's questionable for the Chiefs?". The agent picks the tools.

Every league has schedules, box scores for the games Statpad has collected, and team rosters. Some data covers only some leagues, and for the others the tool says that Statpad doesn't have it:

| Data | Leagues |
| --- | --- |
| Standings | Varies. The tool says so when a league has none yet |
| Injuries | NFL, NCAA football, NBA, NCAA men's basketball, WNBA, MLB, NHL, MLS, NWSL |
| Transactions | NFL, NBA, WNBA, MLB, NHL, NCAA football, Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, Liga MX, MLS, NWSL |

Depth charts and season stats also vary by league and time of year. [Coverage by league](https://statpad.dev/docs/coverage) has the details.

## What isn't available yet

Statpad has none of these. The server's instructions list them, so the agent tells you they're unavailable instead of guessing:

- betting odds and predictions
- polls and rankings
- contracts and awards

It also has no list of a player's games, so the agent reads one game's box score at a time. Some earlier games have no team totals or score by period. For those the agent can add up player lines, and it says when it did. MLB pitchers' wins, losses, saves, holds and blown saves come after the final. Some MLB games, such as some spring training games, have no pitch counts in the lines.

How far back a league's games go varies: some go back to the first game of their latest season, and others start in November 2026 or later. A few MLB games from the 2026 season are available too. No league has seasons before its latest one. [How far back it goes](https://statpad.dev/docs/coverage#how-far-back-it-goes) has each one. Statpad lists every game the league has published with both teams known, through the end of its season, so you can ask about upcoming games too.

## Limits and budgets

The server keeps each tool call small, so an agent can't run up your usage by accident:

- A tool call makes at most 3 requests to Statpad, not counting retries, and gives up after 10 seconds.
- The server retries a failed request once, and never retries a `quota_exhausted` answer.
- A result aims for about 2,000 tokens and never goes past about 6,000. When it trims a list, it says so and tells the agent how to ask for the rest, such as the next page or a filter by team.
- When less than 5% of your monthly allowance is left, every result carries a warning that the agent passes on to you.

Every request the server sends uses your plan's request rate, and every one except a 304 counts against its monthly allowance. The [rate limits guide](https://statpad.dev/docs/get-started/rate-limits) explains the rate and the allowance.

## Privacy

The server runs on your computer. Your key stays in your MCP client's configuration and in the server's environment. The server sends the key only to `api.statpad.dev`, in the `Authorization` header, and never puts it in a tool result or a log line. It logs one line per tool call to stderr, with the tool name, request count, duration and size, and never the arguments or the data. At the `debug` level it also logs each request's path, which holds the league and any game or team id the tool asked for, but never its query string.

The hosted server runs on Cloudflare Workers. It sends your key only to `api.statpad.dev`, in the `Authorization` header, and stores no key you send. When you sign in instead, it verifies the app's access token, which never reaches `api.statpad.dev`, and keeps your MCP connector key encrypted in a Cloudflare Durable Object. It asks Statpad for that key with its own credential and your user id, never with the app's token. It logs one line per tool call with the tool name, request count, duration, size and any error code, and never the key, the arguments or the data.

The agent's questions and the data it reads go to whichever AI model your client uses, under that client's terms.

## Docs search

To let an agent search the Statpad documentation, add the separate docs MCP server at `https://statpad.dev/docs/_mcp/server`. It needs no key. For example, in Claude Code:

```sh
claude mcp add --transport http statpad-docs https://statpad.dev/docs/_mcp/server
```

## Troubleshooting

| Result | What to do |
| --- | --- |
| `unauthorized` | Statpad doesn't accept the key. Copy a current key from the Keys page into `STATPAD_API_KEY`, or into the `Authorization` header for the hosted server, and restart the client. If you signed in, try the call once more; if it fails again, reconnect Statpad in the app. |
| `forbidden` | The key can't read that league. Either your plan doesn't include it, or the alias is wrong. `list_leagues` shows what the key can read. |
| `rate_limited` | The account is sending requests too fast, perhaps from another app. Wait a few seconds. |
| `quota_exhausted` | The account used this month's allowance. The result says when it renews, or you can upgrade the plan. |

Set `STATPAD_MCP_LOG=debug` in the server's environment to also log every request the server sends to Statpad, retries included, with its method, path, status, duration and request ID, in your client's MCP log. Set it to `off` to silence the log. Any other value logs at `info`, and the server warns about it when it starts.

## Versioning

The server follows [semantic versioning](https://semver.org). Until 1.0, a minor release can change tool names, arguments and results. `npx -y @statpad/mcp` runs the latest release, so pin an exact version such as `@statpad/mcp@0.3.0` if you need a fixed one.

## Support

Report bugs in [GitHub issues](https://github.com/statpad-dev/statpad-mcp/issues). For questions about the API, your account or your data, see the [Statpad docs](https://statpad.dev/docs). To change the server itself, read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
