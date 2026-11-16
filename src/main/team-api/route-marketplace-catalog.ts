import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";

const logger = createOpenBotLogger("team-api:marketplace-catalog");
const MARKETPLACE_UPSTREAM_ORIGIN = "https://api.openbot.run";

/**
 * Proxies read-only marketplace catalog requests to the official OpenBot marketplace (api.openbot.run).
 * This enables WebUI and joined client environments to browse the official Skills and Agents marketplaces
 * without cross-origin or proxy blockage.
 */
export async function routeMarketplaceCatalog(context: TeamApiRequestContext): Promise<RouteOutcome> {
  const { method, url, json } = context;
  if (method !== "GET") return "unmatched";

  const path = url.pathname;
  const isMarketplaceRoute =
    path.startsWith("/v1/skills") ||
    path.startsWith("/v1/marketplace/agents") ||
    path.startsWith("/v1/agent-templates");

  if (!isMarketplaceRoute) return "unmatched";

  const targetUrl = new URL(path + url.search, MARKETPLACE_UPSTREAM_ORIGIN);
  try {
    const upstreamRes = await fetch(targetUrl.toString(), {
      method: "GET",
      headers: {
        accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!upstreamRes.ok) {
      logger.warn("Upstream marketplace returned non-OK status", {
        status: upstreamRes.status,
        path,
      });
    }

    const body = await upstreamRes.json();
    return json(upstreamRes.status, isDynamicRecord(body) ? body : null);
  } catch (error) {
    logger.error("Failed to fetch from upstream marketplace", {
      path,
      error: error instanceof Error ? error.message : String(error),
    });
    return json(502, {
      error: "marketplace_upstream_failed",
      message: error instanceof Error ? error.message : "Failed to fetch from upstream marketplace",
    });
  }
}
