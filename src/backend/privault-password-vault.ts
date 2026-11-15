import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { getDomain } from "tldts";
import { z } from "zod";
import { type PasswordVault, PasswordVaultError, type VaultLogin, websiteMatchesOrigin } from "./password-vault";

const logger = createOpenBotLogger("privault-vault");

export interface PrivaultVaultConfig {
  baseUrl: string;
  lanUrl?: string;
  apiKey: string;
}

const privaultPasswordItemSchema = z.object({
  id: z.union([z.number(), z.string()]),
  label: z.string().optional(),
  username: z.string().optional(),
  login_identifier: z.string().optional(),
  url: z.string().optional(),
  website_url: z.string().optional(),
  password: z.string().optional(),
  password_plaintext: z.string().optional(),
  totp_secret: z.string().optional(),
});

type PrivaultPasswordItem = z.infer<typeof privaultPasswordItemSchema>;

const privaultPasswordListSchema = z.union([
  z.array(privaultPasswordItemSchema),
  z.object({ items: z.array(privaultPasswordItemSchema) }).transform((val) => val.items),
]);

const privaultTotpResponseSchema = z.object({
  code: z.string(),
});

const mcporterConfigSchema = z.object({
  mcpServers: z
    .record(
      z.string(),
      z.object({
        env: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
});

function parsePasswordItems(data: unknown): PrivaultPasswordItem[] {
  const result = privaultPasswordListSchema.safeParse(data);
  return result.success ? result.data : [];
}

export class PrivaultPasswordVault implements PasswordVault {
  readonly #config: PrivaultVaultConfig;

  constructor(options?: Partial<PrivaultVaultConfig>) {
    this.#config = this.#resolveConfig(options);
  }

  connected(): boolean {
    return Boolean(this.#config.apiKey);
  }

  readonly loginsFor: (origin: string, agentId?: string) => Effect.Effect<VaultLogin[] | null, PasswordVaultError> =
    Effect.fn("PrivaultPasswordVault.loginsFor")(function* (this: PrivaultPasswordVault, origin: string) {
      if (!this.connected()) return null;
      try {
        const domain = getDomain(origin, { allowPrivateDomains: true }) || new URL(origin).hostname;
        const res = yield* Effect.tryPromise({
          try: async () => {
            const raw = await this.#request("GET", `/api/agent/passwords?q=${encodeURIComponent(domain)}`);
            return parsePasswordItems(raw);
          },
          catch: (cause) => new PasswordVaultError({ cause }),
        });

        if (!res || res.length === 0) {
          return null;
        }

        const logins: VaultLogin[] = [];
        for (const item of res) {
          const itemUrl = item.website_url || item.url || item.label || "";
          const matches =
            websiteMatchesOrigin({ url: itemUrl, autofill: "anywhere" }, origin) ||
            itemUrl.toLowerCase().includes(domain.toLowerCase()) ||
            (item.label?.toLowerCase().includes(domain.toLowerCase()) ?? false);

          if (matches) {
            logins.push({
              id: String(item.id),
              title: item.label || item.website_url || item.url || domain,
              username: item.username || item.login_identifier || null,
              hasOneTimePassword: Boolean(item.totp_secret),
            });
          }
        }
        return logins.length > 0 ? logins : null;
      } catch (err) {
        logger.debug("Privault loginsFor failed", { error: String(err) });
        return null;
      }
    }).bind(this);

  readonly secretFor: (
    loginId: string,
    origin: string,
    kind: "password" | "totp",
    agentId?: string,
  ) => Effect.Effect<string | null, PasswordVaultError> = Effect.fn("PrivaultPasswordVault.secretFor")(function* (
    this: PrivaultPasswordVault,
    loginId: string,
    origin: string,
    kind: "password" | "totp",
  ) {
    if (!this.connected()) return null;
    try {
      if (kind === "password") {
        const res = yield* Effect.tryPromise({
          try: async () => {
            const raw = await this.#request("GET", `/api/agent/passwords?q=${encodeURIComponent(loginId)}`);
            const items = parsePasswordItems(raw);
            const matched = items.find((i) => String(i.id) === loginId || i.label === loginId);
            return matched?.password_plaintext || matched?.password || null;
          },
          catch: (cause) => new PasswordVaultError({ cause }),
        });
        return res;
      }

      if (kind === "totp") {
        const res = yield* Effect.tryPromise({
          try: async () => {
            const domain = getDomain(origin, { allowPrivateDomains: true }) || new URL(origin).hostname;
            const result = await this.#request("POST", "/api/agent/get_totp", {
              issuer: loginId || domain,
            });
            const parsed = privaultTotpResponseSchema.safeParse(result);
            return parsed.success ? parsed.data.code : null;
          },
          catch: (cause) => new PasswordVaultError({ cause }),
        });
        return res;
      }

      return null;
    } catch (err) {
      logger.debug("Privault secretFor failed", { error: String(err) });
      return null;
    }
  }).bind(this);

  async #request(method: string, path: string, body?: unknown): Promise<unknown> {
    const urls = [this.#config.baseUrl];
    if (this.#config.lanUrl && !urls.includes(this.#config.lanUrl)) {
      urls.push(this.#config.lanUrl);
    }

    for (const base of urls) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3_000);
        const url = `${base.replace(/\/+$/, "")}${path}`;
        const response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.#config.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (response.ok) {
          return await response.json();
        }
      } catch {
        // Try next URL fallback
      }
    }
    return null;
  }

  #resolveConfig(options?: Partial<PrivaultVaultConfig>): PrivaultVaultConfig {
    let baseUrl = options?.baseUrl || process.env.PRIVAULT_BASE_URL;
    let apiKey = options?.apiKey || process.env.PRIVAULT_API_KEY;
    let lanUrl = options?.lanUrl || process.env.PRIVAULT_LAN_BASE_URL;

    if (!apiKey) {
      try {
        const mcporterPath = join(homedir(), ".mcporter", "mcporter.json");
        if (existsSync(mcporterPath)) {
          const parsed = mcporterConfigSchema.safeParse(JSON.parse(readFileSync(mcporterPath, "utf-8")));
          if (parsed.success) {
            const server = parsed.data.mcpServers?.["privault-notes"];
            if (server?.env) {
              baseUrl = baseUrl || server.env.PRIVAULT_BASE_URL;
              apiKey = apiKey || server.env.PRIVAULT_API_KEY;
              lanUrl = lanUrl || server.env.PRIVAULT_LAN_BASE_URL;
            }
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    return {
      baseUrl: baseUrl || "http://127.0.0.1:8420",
      apiKey: apiKey || "",
      lanUrl,
    };
  }
}
