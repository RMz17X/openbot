import { createOpenBotLogger } from "@openbot/logging";
import { z } from "zod";

const logger = createOpenBotLogger("boterdrop-client");

const submitResponseSchema = z.object({
  task_id: z.string().optional(),
});

const pollResponseSchema = z.object({
  status: z.string(),
  value: z.unknown().optional(),
  aws_waf_token: z.string().optional(),
  elapsed_time: z.number().optional(),
});

const awsTokenValueSchema = z.object({
  aws_waf_token: z.string().optional(),
  token: z.string().optional(),
});

const cookieItemSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string().optional(),
  path: z.string().optional(),
});

const clearanceValueSchema = z.object({
  cf_clearance: z.string().optional(),
  user_agent: z.string().optional(),
  cookies: z.array(cookieItemSchema).optional(),
});

export interface BoterdropClearanceResult {
  readonly cf_clearance: string;
  readonly user_agent?: string;
  readonly cookies?: Array<{ name: string; value: string; domain?: string; path?: string }>;
  readonly elapsed_time?: number;
  readonly solver_endpoint: string;
}

export interface BoterdropTurnstileResult {
  readonly token: string;
  readonly elapsed_time?: number;
  readonly solver_endpoint: string;
}

export interface BoterdropAwsResult {
  readonly token: string;
  readonly elapsed_time?: number;
  readonly solver_endpoint: string;
}

export interface BoterdropNodeStatus {
  readonly url: string;
  readonly status: "online" | "degraded" | "offline";
  readonly latencyMs?: number;
  readonly message?: string;
}

export interface BoterdropPoolStatusResult {
  readonly active_endpoint: string;
  readonly total_nodes: number;
  readonly online_nodes: number;
  readonly nodes: readonly BoterdropNodeStatus[];
}

/**
 * Verified active Boterdrop solver nodes across our network infrastructure.
 */
export const DEFAULT_BOTERDROP_NODES = [
  "http://100.125.249.105:20011", // agent-server (primary container boterdrop-solver)
  "http://100.125.249.105:2011", // agent-server (secondary container boterdrop-solver-os)
  "http://100.118.16.10:20011", // raspi
  "http://100.81.73.83:20011", // hijilaptop
  "http://100.115.142.127:20011", // agent-x
] as const;

/**
 * Returns candidate Boterdrop solver URLs in priority order.
 * Accepts single URL or comma-separated list.
 */
export function getBoterdropCandidateNodes(overrideUrl?: string): string[] {
  const candidates: string[] = [];

  const add = (raw: string | undefined) => {
    if (!raw?.trim()) return;
    for (const part of raw.split(",")) {
      const clean = part.trim().replace(/\/+$/, "");
      if (clean && !candidates.includes(clean)) {
        candidates.push(clean);
      }
    }
  };

  add(overrideUrl);
  add(process.env.BOTERDROP_NODES);
  add(process.env.BOTERDROP_URLS);
  add(process.env.BOTERDROP_GATEWAY_URL);
  add(process.env.BOTERDROP_URL);

  const envHost = process.env.BOTERDROP_HOST?.trim();
  if (envHost) {
    const formatted = envHost.startsWith("http://") || envHost.startsWith("https://") ? envHost : `http://${envHost}`;
    add(formatted.includes(":") ? formatted : `${formatted}:20011`);
  }

  // Fallback to verified infrastructure nodes
  for (const defaultNode of DEFAULT_BOTERDROP_NODES) {
    if (!candidates.includes(defaultNode)) {
      candidates.push(defaultNode);
    }
  }

  return candidates;
}

interface NodeLatencyRecord {
  latencyMs: number;
  lastChecked: number;
  online: boolean;
}

const nodeLatencyCache = new Map<string, NodeLatencyRecord>();
const LATENCY_CACHE_TTL_MS = 60_000;

export function recordNodeLatency(url: string, latencyMs: number, online: boolean): void {
  nodeLatencyCache.set(url, {
    latencyMs,
    lastChecked: Date.now(),
    online,
  });
}

function sortCandidatesByLatency(nodes: string[], now: number): string[] {
  return [...nodes].sort((a, b) => {
    const recA = nodeLatencyCache.get(a);
    const recB = nodeLatencyCache.get(b);

    const freshA = recA && now - recA.lastChecked < LATENCY_CACHE_TTL_MS;
    const freshB = recB && now - recB.lastChecked < LATENCY_CACHE_TTL_MS;

    if (freshA && freshB) {
      if (recA.online !== recB.online) {
        return recA.online ? -1 : 1;
      }
      return recA.latencyMs - recB.latencyMs;
    }
    if (freshA) {
      return recA.online ? -1 : 1;
    }
    if (freshB) {
      return recB.online ? 1 : -1;
    }
    return 0;
  });
}

/**
 * Returns candidate Boterdrop solver URLs ordered by lowest latency.
 * Healthy nodes with lowest latency come first.
 */
export function getOrderedBoterdropNodes(overrideUrl?: string): string[] {
  const candidates = getBoterdropCandidateNodes(overrideUrl);
  if (candidates.length <= 1) return candidates;

  const now = Date.now();
  const [first, ...rest] = candidates;
  if (overrideUrl && first === overrideUrl.trim().replace(/\/+$/, "")) {
    return [first, ...sortCandidatesByLatency(rest, now)];
  }

  return sortCandidatesByLatency(candidates, now);
}

/**
 * Resolves the primary gateway from candidates, prioritizing the lowest latency node.
 */
export function resolveBoterdropGateway(overrideUrl?: string): string {
  const nodes = getOrderedBoterdropNodes(overrideUrl);
  return nodes[0] ?? DEFAULT_BOTERDROP_NODES[0];
}

/**
 * Probes candidate nodes concurrently and selects the fastest healthy node.
 */
export async function getHealthyBoterdropGateway(overrideUrl?: string): Promise<string> {
  const candidates = getBoterdropCandidateNodes(overrideUrl);
  if (candidates.length <= 1) {
    return candidates[0] ?? DEFAULT_BOTERDROP_NODES[0];
  }

  // Quick parallel ping with short timeout
  const probePromises = candidates.map(async (url) => {
    const start = Date.now();
    try {
      const pingUrl = new URL("/openapi.json", url);
      const res = await fetch(pingUrl.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(1_500),
      });
      const latency = Date.now() - start;
      const ok = res.ok;
      recordNodeLatency(url, latency, ok);
      return { url, latency, ok };
    } catch {
      recordNodeLatency(url, 9999, false);
      return { url, latency: 9999, ok: false };
    }
  });

  const results = await Promise.all(probePromises);
  const healthy = results.filter((r) => r.ok).sort((a, b) => a.latency - b.latency);
  if (healthy.length > 0 && healthy[0]) {
    return healthy[0].url;
  }

  return candidates[0] ?? DEFAULT_BOTERDROP_NODES[0];
}

async function pollTaskResult(
  gateway: string,
  taskId: string,
  timeoutSec: number,
): Promise<z.infer<typeof pollResponseSchema>> {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const url = new URL("/result", gateway);
      url.searchParams.set("id", taskId);
      const res = await fetch(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const raw = await res.json();
        const parsed = pollResponseSchema.safeParse(raw);
        if (parsed.success && (parsed.data.status === "success" || parsed.data.status === "error")) {
          return parsed.data;
        }
      }
    } catch {
      // Continue polling until deadline
    }
  }
  throw new Error(`Boterdrop task ${taskId} did not complete within ${timeoutSec} seconds.`);
}

/** Check solver pool health status across all nodes. */
export async function getBoterdropPoolStatus(overrideUrl?: string): Promise<BoterdropPoolStatusResult> {
  const candidates = getBoterdropCandidateNodes(overrideUrl);
  const nodeStatuses: BoterdropNodeStatus[] = await Promise.all(
    candidates.map(async (url) => {
      const start = Date.now();
      try {
        const pingUrl = new URL("/openapi.json", url);
        const res = await fetch(pingUrl.toString(), {
          method: "GET",
          signal: AbortSignal.timeout(2_000),
        });
        const latencyMs = Date.now() - start;
        if (res.ok) {
          recordNodeLatency(url, latencyMs, true);
          return { url, status: "online" as const, latencyMs };
        }
        recordNodeLatency(url, latencyMs, false);
        return { url, status: "degraded" as const, latencyMs, message: `HTTP ${res.status}` };
      } catch (error) {
        recordNodeLatency(url, 9999, false);
        return {
          url,
          status: "offline" as const,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );

  const onlineNodes = nodeStatuses.filter((n) => n.status === "online");
  const fastest = [...onlineNodes].sort((a, b) => (a.latencyMs ?? 0) - (b.latencyMs ?? 0));
  const active_endpoint = fastest[0]?.url ?? candidates[0] ?? DEFAULT_BOTERDROP_NODES[0];

  return {
    active_endpoint,
    total_nodes: nodeStatuses.length,
    online_nodes: onlineNodes.length,
    nodes: nodeStatuses,
  };
}

/**
 * Solve Cloudflare Under-Attack / Challenge clearance page with automatic multi-node failover.
 */
export async function solveCloudflareClearance(
  targetUrl: string,
  timeoutSec = 45,
  overrideUrl?: string,
): Promise<BoterdropClearanceResult> {
  const candidates = getOrderedBoterdropNodes(overrideUrl);
  let lastError: Error | null = null;

  for (const gateway of candidates) {
    try {
      logger.info("Attempting Cloudflare clearance from solver node", { gateway, targetUrl, timeoutSec });
      const submitUrl = new URL("/clearance", gateway);
      submitUrl.searchParams.set("url", targetUrl);
      submitUrl.searchParams.set("timeout", String(timeoutSec));

      const submitRes = await fetch(submitUrl.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });

      if (submitRes.status !== 202) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const submitRaw = await submitRes.json();
      const submitData = submitResponseSchema.safeParse(submitRaw);
      const taskId = submitData.success ? submitData.data.task_id : undefined;
      if (!taskId) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const pollRes = await pollTaskResult(gateway, taskId, timeoutSec + 15);
      if (pollRes.status !== "success") {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const clearanceData = clearanceValueSchema.safeParse(pollRes.value);
      const cf_clearance = clearanceData.success ? (clearanceData.data.cf_clearance ?? "") : "";
      if (cf_clearance) {
        recordNodeLatency(gateway, pollRes.elapsed_time ? pollRes.elapsed_time * 1000 : 100, true);
        return {
          cf_clearance,
          user_agent: clearanceData.success ? clearanceData.data.user_agent : undefined,
          cookies: clearanceData.success ? clearanceData.data.cookies : undefined,
          elapsed_time: pollRes.elapsed_time,
          solver_endpoint: gateway,
        };
      }
    } catch (err) {
      recordNodeLatency(gateway, 9999, false);
      lastError = err instanceof Error ? err : new Error(String(err));
      logger.warn("Solver node attempt failed, trying next candidate", { gateway, error: String(err) });
    }
  }

  throw new Error(`All Boterdrop solver nodes failed for clearance. Last error: ${lastError?.message ?? "unknown"}`);
}

/**
 * Solve a Cloudflare Turnstile challenge with automatic multi-node failover.
 */
export async function solveTurnstile(
  targetUrl: string,
  sitekey: string,
  action?: string,
  overrideUrl?: string,
): Promise<BoterdropTurnstileResult> {
  const candidates = getOrderedBoterdropNodes(overrideUrl);
  let lastError: Error | null = null;

  for (const gateway of candidates) {
    try {
      logger.info("Attempting Turnstile token from solver node", { gateway, targetUrl, sitekey });
      const submitUrl = new URL("/turnstile", gateway);
      submitUrl.searchParams.set("url", targetUrl);
      submitUrl.searchParams.set("sitekey", sitekey);
      if (action) {
        submitUrl.searchParams.set("action", action);
      }

      const submitRes = await fetch(submitUrl.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });

      if (submitRes.status !== 202) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const submitRaw = await submitRes.json();
      const submitData = submitResponseSchema.safeParse(submitRaw);
      const taskId = submitData.success ? submitData.data.task_id : undefined;
      if (!taskId) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const pollRes = await pollTaskResult(gateway, taskId, 90);
      if (pollRes.status !== "success") {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const token = typeof pollRes.value === "string" ? pollRes.value : "";
      if (token) {
        recordNodeLatency(gateway, pollRes.elapsed_time ? pollRes.elapsed_time * 1000 : 100, true);
        return {
          token,
          elapsed_time: pollRes.elapsed_time,
          solver_endpoint: gateway,
        };
      }
    } catch (err) {
      recordNodeLatency(gateway, 9999, false);
      lastError = err instanceof Error ? err : new Error(String(err));
      logger.warn("Turnstile solve attempt failed on node, trying next candidate", { gateway, error: String(err) });
    }
  }

  throw new Error(`All Boterdrop solver nodes failed for Turnstile. Last error: ${lastError?.message ?? "unknown"}`);
}

/**
 * Solve AWS WAF challenge page with automatic multi-node failover.
 */
export async function solveAwsWafToken(
  targetUrl: string,
  timeoutSec = 45,
  overrideUrl?: string,
): Promise<BoterdropAwsResult> {
  const candidates = getOrderedBoterdropNodes(overrideUrl);
  let lastError: Error | null = null;

  for (const gateway of candidates) {
    try {
      logger.info("Attempting AWS WAF token from solver node", { gateway, targetUrl, timeoutSec });
      const submitUrl = new URL("/aws-token", gateway);
      submitUrl.searchParams.set("url", targetUrl);
      submitUrl.searchParams.set("timeout", String(timeoutSec));

      const submitRes = await fetch(submitUrl.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });

      if (submitRes.status !== 202) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const submitRaw = await submitRes.json();
      const submitData = submitResponseSchema.safeParse(submitRaw);
      const taskId = submitData.success ? submitData.data.task_id : undefined;
      if (!taskId) {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      const pollRes = await pollTaskResult(gateway, taskId, timeoutSec + 15);
      if (pollRes.status !== "success") {
        recordNodeLatency(gateway, 9999, false);
        continue;
      }

      let token = "";
      if (typeof pollRes.aws_waf_token === "string" && pollRes.aws_waf_token.length > 0) {
        token = pollRes.aws_waf_token;
      } else if (typeof pollRes.value === "string") {
        token = pollRes.value;
      } else if (pollRes.value && typeof pollRes.value === "object") {
        const parsed = awsTokenValueSchema.safeParse(pollRes.value);
        if (parsed.success) {
          token = parsed.data.aws_waf_token ?? parsed.data.token ?? "";
        }
      }

      if (token) {
        recordNodeLatency(gateway, pollRes.elapsed_time ? pollRes.elapsed_time * 1000 : 100, true);
        return {
          token,
          elapsed_time: pollRes.elapsed_time,
          solver_endpoint: gateway,
        };
      }

      recordNodeLatency(gateway, 9999, false);
      logger.warn("AWS token solve returned empty token, trying next candidate", { gateway });
    } catch (err) {
      recordNodeLatency(gateway, 9999, false);
      lastError = err instanceof Error ? err : new Error(String(err));
      logger.warn("AWS token solve attempt failed on node, trying next candidate", { gateway, error: String(err) });
    }
  }

  throw new Error(`All Boterdrop solver nodes failed for AWS WAF. Last error: ${lastError?.message ?? "unknown"}`);
}
