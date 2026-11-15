import { createOpenBotLogger } from "@openbot/logging";
import { z } from "zod";

const logger = createOpenBotLogger("boterdrop-client");

const submitResponseSchema = z.object({
  task_id: z.string().optional(),
});

const pollResponseSchema = z.object({
  status: z.string(),
  value: z.unknown().optional(),
  elapsed_time: z.number().optional(),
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

export interface BoterdropStatusResult {
  readonly status: "ok" | "degraded" | "error";
  readonly active_endpoint: string;
  readonly message?: string;
}

/**
 * Resolves the Boterdrop solver endpoint URL.
 * Priority:
 * 1. Explicit override passed by user/agent (solverUrl)
 * 2. Process env BOTERDROP_GATEWAY_URL
 * 3. Process env BOTERDROP_URL
 * 4. Process env BOTERDROP_HOST (e.g. "http://${BOTERDROP_HOST}:20011")
 * 5. Default fallback to known solver nodes: http://100.118.16.10:20011, http://127.0.0.1:20011
 */
export function resolveBoterdropGateway(overrideUrl?: string): string {
  if (overrideUrl?.trim()) {
    return overrideUrl.trim().replace(/\/+$/, "");
  }

  const envGateway = process.env.BOTERDROP_GATEWAY_URL?.trim() || process.env.BOTERDROP_URL?.trim();
  if (envGateway) {
    return envGateway.replace(/\/+$/, "");
  }

  const envHost = process.env.BOTERDROP_HOST?.trim();
  if (envHost) {
    const formatted = envHost.startsWith("http://") || envHost.startsWith("https://") ? envHost : `http://${envHost}`;
    return formatted.includes(":") ? formatted.replace(/\/+$/, "") : `${formatted.replace(/\/+$/, "")}:20011`;
  }

  // Known active default solver node
  return "http://100.118.16.10:20011";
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

/** Check solver pool health status. */
export async function getBoterdropStatus(overrideUrl?: string): Promise<BoterdropStatusResult> {
  const gateway = resolveBoterdropGateway(overrideUrl);
  try {
    const url = new URL("/openapi.json", gateway);
    const res = await fetch(url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(3_000),
    });
    if (res.ok) {
      return { status: "ok", active_endpoint: gateway };
    }
    return { status: "degraded", active_endpoint: gateway, message: `HTTP ${res.status}` };
  } catch (error) {
    return {
      status: "error",
      active_endpoint: gateway,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Solve Cloudflare Under-Attack / Challenge clearance page to obtain cf_clearance cookie.
 */
export async function solveCloudflareClearance(
  targetUrl: string,
  timeoutSec = 45,
  overrideUrl?: string,
): Promise<BoterdropClearanceResult> {
  const gateway = resolveBoterdropGateway(overrideUrl);
  logger.info("Requesting Cloudflare clearance from Boterdrop solver", { gateway, targetUrl, timeoutSec });

  const submitUrl = new URL("/clearance", gateway);
  submitUrl.searchParams.set("url", targetUrl);
  submitUrl.searchParams.set("timeout", String(timeoutSec));

  const submitRes = await fetch(submitUrl.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (submitRes.status !== 202) {
    const body = await submitRes.text();
    throw new Error(`Boterdrop clearance submit failed with HTTP ${submitRes.status}: ${body.slice(0, 200)}`);
  }

  const submitRaw = await submitRes.json();
  const submitData = submitResponseSchema.safeParse(submitRaw);
  const taskId = submitData.success ? submitData.data.task_id : undefined;
  if (!taskId) {
    throw new Error("Boterdrop clearance response did not include task_id.");
  }

  const pollRes = await pollTaskResult(gateway, taskId, timeoutSec + 15);
  if (pollRes.status !== "success") {
    throw new Error(`Boterdrop clearance failed: ${String(pollRes.value ?? "unknown error")}`);
  }

  const clearanceData = clearanceValueSchema.safeParse(pollRes.value);
  const cf_clearance = clearanceData.success ? (clearanceData.data.cf_clearance ?? "") : "";
  if (!cf_clearance) {
    throw new Error("Boterdrop clearance succeeded but cf_clearance cookie was empty.");
  }

  return {
    cf_clearance,
    user_agent: clearanceData.success ? clearanceData.data.user_agent : undefined,
    cookies: clearanceData.success ? clearanceData.data.cookies : undefined,
    elapsed_time: pollRes.elapsed_time,
    solver_endpoint: gateway,
  };
}

/**
 * Solve a Cloudflare Turnstile challenge and return the response token.
 */
export async function solveTurnstile(
  targetUrl: string,
  sitekey: string,
  action?: string,
  overrideUrl?: string,
): Promise<BoterdropTurnstileResult> {
  const gateway = resolveBoterdropGateway(overrideUrl);
  logger.info("Requesting Turnstile token from Boterdrop solver", { gateway, targetUrl, sitekey });

  const submitUrl = new URL("/turnstile", gateway);
  submitUrl.searchParams.set("url", targetUrl);
  submitUrl.searchParams.set("sitekey", sitekey);
  if (action) {
    submitUrl.searchParams.set("action", action);
  }

  const submitRes = await fetch(submitUrl.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (submitRes.status !== 202) {
    const body = await submitRes.text();
    throw new Error(`Boterdrop turnstile submit failed with HTTP ${submitRes.status}: ${body.slice(0, 200)}`);
  }

  const submitRaw = await submitRes.json();
  const submitData = submitResponseSchema.safeParse(submitRaw);
  const taskId = submitData.success ? submitData.data.task_id : undefined;
  if (!taskId) {
    throw new Error("Boterdrop turnstile response did not include task_id.");
  }

  const pollRes = await pollTaskResult(gateway, taskId, 90);
  if (pollRes.status !== "success") {
    throw new Error(`Boterdrop turnstile failed: ${String(pollRes.value ?? "unknown error")}`);
  }

  const token = typeof pollRes.value === "string" ? pollRes.value : "";
  if (!token) {
    throw new Error("Boterdrop turnstile returned empty token.");
  }

  return {
    token,
    elapsed_time: pollRes.elapsed_time,
    solver_endpoint: gateway,
  };
}

/**
 * Solve AWS WAF challenge page and obtain aws-waf-token cookie.
 */
export async function solveAwsWafToken(
  targetUrl: string,
  timeoutSec = 45,
  overrideUrl?: string,
): Promise<BoterdropAwsResult> {
  const gateway = resolveBoterdropGateway(overrideUrl);
  logger.info("Requesting AWS WAF token from Boterdrop solver", { gateway, targetUrl, timeoutSec });

  const submitUrl = new URL("/aws-token", gateway);
  submitUrl.searchParams.set("url", targetUrl);
  submitUrl.searchParams.set("timeout", String(timeoutSec));

  const submitRes = await fetch(submitUrl.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (submitRes.status !== 202) {
    const body = await submitRes.text();
    throw new Error(`Boterdrop AWS token submit failed with HTTP ${submitRes.status}: ${body.slice(0, 200)}`);
  }

  const submitRaw = await submitRes.json();
  const submitData = submitResponseSchema.safeParse(submitRaw);
  const taskId = submitData.success ? submitData.data.task_id : undefined;
  if (!taskId) {
    throw new Error("Boterdrop AWS token response did not include task_id.");
  }

  const pollRes = await pollTaskResult(gateway, taskId, timeoutSec + 15);
  if (pollRes.status !== "success") {
    throw new Error(`Boterdrop AWS token failed: ${String(pollRes.value ?? "unknown error")}`);
  }

  const token = typeof pollRes.value === "string" ? pollRes.value : "";
  return {
    token,
    elapsed_time: pollRes.elapsed_time,
    solver_endpoint: gateway,
  };
}
