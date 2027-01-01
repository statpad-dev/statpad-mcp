import { DurableObject } from 'cloudflare:workers';

import { createStatpadHttpHandler, json, type StatpadHttpHandler } from '../src/http.js';
import type { Logger } from '../src/log.js';
import { connectorExchange, KeyKeeper, type KeyOutcome } from './connector.js';

interface Env {
  /** Overrides https://api.statpad.dev, such as for a staging API. */
  STATPAD_BASE_URL?: string;
  /** This server's URL, the OAuth resource and token audience. */
  MCP_RESOURCE_URL?: string;
  /** The authorization server, the Clerk instance's issuer. */
  CLERK_ISSUER?: string;
  /** Where sporty-portal serves connector keys. */
  PORTAL_URL?: string;
  /** `on` answers 403 to MCP requests sent over plain HTTP. Anything else serves them. */
  REQUIRE_HTTPS?: string;
  /** A Worker secret: the token this server authenticates to sporty-portal with, its MCP_SERVICE_TOKEN. */
  PORTAL_SERVICE_TOKEN?: string;
  /** A Worker secret: 32 random bytes, base64, that encrypt the connector keys. */
  CONNECTOR_KEY_SECRET?: string;
  /** One Durable Object per Clerk user, which keeps that user's connector key. */
  CONNECTOR_KEYS?: DurableObjectNamespace<ConnectorKeys>;
}

const DOCS = 'https://statpad.dev/docs/mcp';
const METADATA_PATH = '/.well-known/oauth-protected-resource';

/** One JSON line per event, which Workers Logs indexes. Nothing logged here carries a key or a token. */
const logger: Logger = (level, message, fields) => {
  if (level === 'debug') return;
  console.log(JSON.stringify({ level, message, ...fields }));
};

let handler: StatpadHttpHandler | undefined;

interface OAuth {
  resource: string;
  issuer: string;
  metadata: string;
  keys: DurableObjectNamespace<ConnectorKeys>;
}

/** Sign-in is on only when every setting and secret it needs is present. */
function oauth(env: Env): OAuth | undefined {
  const { CLERK_ISSUER, MCP_RESOURCE_URL, PORTAL_URL, PORTAL_SERVICE_TOKEN, CONNECTOR_KEY_SECRET, CONNECTOR_KEYS } = env;
  if (!CLERK_ISSUER || !MCP_RESOURCE_URL || !PORTAL_URL || !PORTAL_SERVICE_TOKEN || !CONNECTOR_KEY_SECRET || !CONNECTOR_KEYS) return undefined;
  const resource = new URL(MCP_RESOURCE_URL);
  return { resource: MCP_RESOURCE_URL, issuer: CLERK_ISSUER, metadata: `${resource.origin}${METADATA_PATH}${resource.pathname}`, keys: CONNECTOR_KEYS };
}

function build(env: Env): StatpadHttpHandler {
  const auth = oauth(env);
  const options = { baseUrl: env.STATPAD_BASE_URL || undefined, logger, requireHttps: env.REQUIRE_HTTPS === 'on' };
  if (!auth) return createStatpadHttpHandler(options);
  return createStatpadHttpHandler({
    ...options,
    resourceMetadata: auth.metadata,
    exchange: connectorExchange({
      issuer: auth.issuer,
      resource: auth.resource,
      challenge: `Bearer realm="statpad", error="invalid_token", resource_metadata="${auth.metadata}"`,
      keeper: (user) => auth.keys.get(auth.keys.idFromName(user)),
    }),
  });
}

/** Keeps one Clerk user's connector key; see KeyKeeper. */
export class ConnectorKeys extends DurableObject<Env> {
  readonly #keeper = new KeyKeeper(this.ctx.storage, {
    portalUrl: this.env.PORTAL_URL ?? '',
    serviceToken: this.env.PORTAL_SERVICE_TOKEN ?? '',
    secret: this.env.CONNECTOR_KEY_SECRET ?? '',
    logger,
  });

  key(user: string): Promise<KeyOutcome> {
    return this.#keeper.key(user);
  }

  reject(user: string, apiKey: string): Promise<void> {
    return this.#keeper.reject(user, apiKey);
  }
}

const PUBLIC = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' };

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const auth = oauth(env);
    if (url.pathname === '/mcp') {
      handler ??= build(env);
      return handler(request);
    }
    if (auth && (url.pathname === METADATA_PATH || url.pathname === `${METADATA_PATH}/mcp`)) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...PUBLIC, 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' } });
      return json(
        200,
        {
          resource: auth.resource,
          authorization_servers: [auth.issuer],
          bearer_methods_supported: ['header'],
          scopes_supported: ['profile', 'email', 'offline_access'],
          resource_name: 'Statpad',
          resource_documentation: DOCS,
        },
        PUBLIC,
      );
    }
    if (auth && url.pathname === '/.well-known/oauth-authorization-server') {
      // For clients that look for the authorization server's metadata on this origin instead of
      // following the protected resource metadata.
      const upstream = await fetch(`${auth.issuer}/.well-known/oauth-authorization-server`, { cf: { cacheTtl: 3600 } });
      return new Response(upstream.body, { status: upstream.status, headers: { 'Content-Type': 'application/json', ...PUBLIC } });
    }
    if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) return Response.redirect(DOCS, 302);
    return new Response(`Not found. The Statpad MCP endpoint is https://mcp.statpad.dev/mcp, and its docs are at ${DOCS}.\n`, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },
} satisfies ExportedHandler<Env>;
