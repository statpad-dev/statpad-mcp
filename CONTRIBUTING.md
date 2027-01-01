# Contributing

This repository is the Statpad MCP server, published to npm as `@statpad/mcp`. It wraps the TypeScript SDK, `@statpad/sdk`, in twelve read-only tools.

## Development loop

You need Node.js 20 or later. CI uses Node 24.

```sh
npm ci
npm test
```

`npm run check` runs what CI runs: the type check, the tests, the build, a check that the packed tarball holds only `dist/`, `README.md`, `LICENSE` and `package.json`, and a type check and dry-run bundle of the Worker. Run it before you push. Every script is a Node script, so it works the same in Windows cmd, PowerShell and a Linux shell.

To try the built server in a client, build it and point the client at `dist/stdio.js`:

```sh
npm run build
claude mcp add statpad-dev -e STATPAD_API_KEY=sporty_... -- node /path/to/statpad-mcp/dist/stdio.js
```

To try the remote entry, run the Worker locally and connect over HTTP:

```sh
npx wrangler dev
claude mcp add --transport http statpad-local http://localhost:8790/mcp --header "Authorization: Bearer sporty_..."
```

The MCP Inspector works the same way:

```sh
npx @modelcontextprotocol/inspector -e STATPAD_API_KEY=sporty_... node dist/stdio.js
```

`STATPAD_BASE_URL` points the server at another API, such as a local `sporty-api`. `STATPAD_MCP_LOG` sets the stderr log level to `debug`, `info`, `warn`, `error` or `off`. `debug` adds one line per HTTP request, the SDK's retries included, with its method, path, status, duration and request ID.

## Layout

- `src/tools/` has one module per tool. Each declares its input and output schemas with zod and a `run` function that takes the arguments and a `CallContext`. Tools never touch a transport.
- `src/coverage.ts` lists the leagues and which data each has, except standings: `get_standings` goes by what the API returns, so it needs no list. The instructions, tool descriptions and notes on empty results read it. `test/coverage.test.ts` checks it against the API spec inside `@statpad/sdk`, the README and the evals, and fails when the spec has a read with neither a tool nor a stated reason for none. So after an SDK upgrade, the tests say what to add.
- `src/context.ts` creates one Statpad client per tool call, with one shared 10-second abort signal, the request counter that stops a fourth request, and the allowance read from the `RateLimit` headers.
- `src/server.ts` registers the tools on an `McpServer` and turns results and errors into tool results. `src/errors.ts` writes the error messages the model reads.
- `src/stdio.ts` is the `npx` entry point. It checks `STATPAD_API_KEY` and serves `createStatpadMcpServer` over stdio.
- `src/http.ts` is the remote entry. It takes the caller's key from `Authorization: Bearer`, refuses a request without one or with a key in the query string, and serves `createStatpadMcpServer` statelessly through `createMcpHandler`, one server per request.
- `worker/index.ts` is the Cloudflare Worker behind `https://mcp.statpad.dev`. It serves `src/http.ts` at `/mcp`, the OAuth protected resource metadata at `/.well-known/oauth-protected-resource/mcp`, redirects `/` to the docs and answers 404 to everything else. `wrangler.jsonc` configures it. It isn't part of the npm package.
- `worker/connector.ts` lets a client sign in instead of sending a key. The Statpad Clerk instance is the authorization server. A bearer token that doesn't start with `sporty_` must be a Clerk access token for `https://mcp.statpad.dev/mcp` with an expiry and a subject; the Worker verifies it and it goes nowhere else. The `ConnectorKeys` Durable Object, one per Clerk user, keeps that user's connector key AES-GCM encrypted. On first use it asks sporty-portal (`POST /v1/portal/connector-key`) for one, authenticated with the Worker's own `PORTAL_SERVICE_TOKEN` and naming only the user id, so concurrent first calls share one issuance. A key the API rejects is dropped unless a newer one has replaced it, and the next call gets a new one. The connector key never reaches the client.

Keep a tool within 3 requests and its default result within about 2,000 tokens. The tests check both for every tool. The file `test/__snapshots__/tools-list.json` is the schema contract, so change a tool's description or schema only on purpose. After you review a change, `npx vitest run -u` rewrites the file.

## Tests and fixtures

The tests connect a real MCP client to the server in memory, and a stubbed `fetch` answers from `test/fixtures/`. They never call the network. Most tests speak the 2026-07-28 protocol through `createMcpHandler`, and one connects a 2025-era client through the SDK's in-memory linked pair.

[test/fixtures/README.md](test/fixtures/README.md) says where each fixture came from and how to refresh it. The game files are public Statpad samples. The schedule and team lists come from the examples in the API spec, because Statpad publishes no samples of them.

`npm run check:live` builds the server and runs it over stdio against the real API without a real key. It confirms that a malformed key stops the server at startup, and that a well-formed key Statpad never issued gets through initialize and tools/list. It then asks the API directly what it answers for that key, and checks that `list_leagues` maps the same answer. The API should answer 401, which maps to `unauthorized`. Any other answer passes with a warning, because the unauthorized path went untested. It needs the network, so CI doesn't run it.

`npm run test:live` builds the server and runs it over stdio with a real key from `STATPAD_API_KEY`, twice: once with a legacy client and once with a client pinned to protocol 2026-07-28. Each time it calls the game tools on the last finished game it finds in the past 14 days, and the league tools on that game's league, checks that every structured result matches its text, maps an unknown game to `not_found` and checks that the key never appears in tool output or server logs. The Live workflow runs it every week and on demand, with the key stored as the `STATPAD_API_KEY` secret in the repository's `live` environment.

## Evals

[evals/questions.md](evals/questions.md) holds 58 questions a person might ask an agent, each with the tool calls it should make and what a correct answer must contain or must decline. For some, such as betting odds, or injuries in most soccer leagues, the right answer is "not available". The tests can't judge an answer, so run the evals by hand before a release that changes a tool, its description or the server instructions:

1. Connect the built server to Claude Code or Claude Desktop with a real key, as shown above.
2. Ask each question in a new conversation, on a day with live games for the live questions.
3. Compare the tool calls and the answer with the entry. Note any miss next to the question.

## The hosted server

The Worker deploys by hand from a machine signed in to Wrangler on the Statpad Cloudflare account. Deploy from an up-to-date `main` after the change merges:

```sh
git switch main && git pull && npm ci && npm run check
npm run deploy
```

It doesn't wait for an npm release, so a merged change reaches the hosted server when it's deployed. Sign-in stays off until both Worker secrets are set. `CONNECTOR_KEY_SECRET` holds 32 random bytes in base64, which encrypt the stored connector keys; changing it makes every stored key unreadable, so each user gets a new one on their next call. `PORTAL_SERVICE_TOKEN` is the same value as sporty-portal's `MCP_SERVICE_TOKEN`. Set each once with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put <NAME>`, and give the portal the same service token.

`REQUIRE_HTTPS` in `wrangler.jsonc` decides what happens to an MCP request sent over plain HTTP. `on` answers `403` with a message to use `https://`, before the credential is read. Anything else serves it. Deploy again to change it.

## Releases

1. Bump the version to the same value everywhere it appears: `version` in `package.json`, the two top-level `version` fields in `package-lock.json`, both `version` fields in `server.json`, `VERSION` in `src/version.ts` and the `User-Agent` string in `test/safety.test.ts`. The tests fail if they disagree.
2. Merge to `main`.
3. Publish a GitHub release whose tag is that version with a `v` in front, such as `v0.1.0`.

The Release workflow checks the tag against `package.json` and `server.json`, refuses `file:` dependencies, runs `npm run check`, and stages the package with `npm stage publish` through npm trusted publishing. A maintainer then approves the staged version on npmjs.com.

Once a maintainer approves that version on npm, the MCP Registry workflow publishes it on its next successful daily run. It looks up npm's latest version, does nothing if the registry already has it, and stops without publishing if the registry answers anything other than found or not found. It only looks at npm's latest version, so if two releases reach npm between daily runs, publish the older one by its tag. To publish sooner, run it from the Actions tab, or with `gh workflow run mcp-registry.yml -f tag=v0.1.0`. It checks out the tag, confirms that npm serves that version with the `mcpName` from `server.json`, and publishes `server.json` with `mcp-publisher`. It signs in with the workflow's GitHub OIDC token, because the registry only grants the `io.github.statpad-dev` namespace to statpad-dev owners, and `mcp-publisher login github` on a laptop can't read organization roles.
