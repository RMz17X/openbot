import {
  Badge,
  Button,
  Check,
  CircleAlert,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  LoaderCircle,
  RefreshCw,
  SettingsSection,
  ShieldCheck,
  Zap,
} from "@openbot/ui";
import { createEffect, createSignal, For, Show } from "solid-js";
import { useText } from "../../text";

export interface SolverNodeInfo {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly tag?: "primary" | "secondary";
}

export const DEFAULT_SOLVER_NODES: readonly SolverNodeInfo[] = [
  {
    id: "agent-server-primary",
    label: "agent-server:20011",
    url: "http://100.125.249.105:20011",
    tag: "primary",
  },
  {
    id: "agent-server-secondary",
    label: "agent-server:2011",
    url: "http://100.125.249.105:2011",
    tag: "secondary",
  },
  {
    id: "raspi",
    label: "raspi:20011",
    url: "http://100.118.16.10:20011",
  },
  {
    id: "hijilaptop",
    label: "hijilaptop:20011",
    url: "http://100.81.73.83:20011",
  },
  {
    id: "agent-x",
    label: "agent-x:20011",
    url: "http://100.115.142.127:20011",
  },
];

export interface NodeTestResult {
  testing: boolean;
  online: boolean | null;
  latencyMs?: number;
  error?: string;
}

export interface BrowserSolversSectionProps {
  disabled?: boolean;
  activeUrl?: string;
  onSetActiveUrl?: (url: string) => Promise<void> | void;
  onTestNode?: (url: string) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}

const STORAGE_KEY = "openbot.browser.solver_url";
const PRIMARY_DEFAULT_URL = "http://100.125.249.105:20011";

export function BrowserSolversSection(props: BrowserSolversSectionProps) {
  const { t } = useText();
  const [activeUrl, setActiveUrl] = createSignal<string>(
    props.activeUrl ??
      (typeof localStorage !== "undefined"
        ? (localStorage.getItem(STORAGE_KEY) ?? PRIMARY_DEFAULT_URL)
        : PRIMARY_DEFAULT_URL),
  );
  const [nodeTests, setNodeTests] = createSignal<Record<string, NodeTestResult>>({});
  const [customInput, setCustomInput] = createSignal("");
  const [testingAll, setTestingAll] = createSignal(false);

  async function pingNode(url: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    if (props.onTestNode) {
      return props.onTestNode(url);
    }
    const start = performance.now();
    try {
      const pingUrl = new URL("/openapi.json", url).toString();
      await fetch(pingUrl, {
        method: "GET",
        mode: "no-cors",
        signal: AbortSignal.timeout(3000),
      });
      const latencyMs = Math.round(performance.now() - start);
      return { ok: true, latencyMs };
    } catch (error) {
      return {
        ok: false,
        latencyMs: 0,
        error: error instanceof Error ? error.message : "Node unreachable",
      };
    }
  }

  async function testNode(url: string): Promise<void> {
    setNodeTests((prev) => {
      const current = prev[url];
      const next: Record<string, NodeTestResult> = { ...prev };
      next[url] = {
        testing: true,
        online: current ? current.online : null,
        latencyMs: current ? current.latencyMs : undefined,
      };
      return next;
    });
    const result = await pingNode(url);
    setNodeTests((prev) => {
      const next: Record<string, NodeTestResult> = { ...prev };
      next[url] = {
        testing: false,
        online: result.ok,
        latencyMs: result.ok ? result.latencyMs : undefined,
        error: result.error,
      };
      return next;
    });
  }

  async function testAll(): Promise<void> {
    if (testingAll()) return;
    setTestingAll(true);
    const urls = [...DEFAULT_SOLVER_NODES.map((n) => n.url)];
    const currentActive = activeUrl();
    if (currentActive && !urls.includes(currentActive)) {
      urls.push(currentActive);
    }
    try {
      await Promise.all(urls.map((u) => testNode(u)));
    } finally {
      setTestingAll(false);
    }
  }

  function handleSelectActive(url: string): void {
    setActiveUrl(url);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(STORAGE_KEY, url);
      } catch {
        // Safe fallback
      }
    }
    void props.onSetActiveUrl?.(url);
  }

  function handleAddCustom(): void {
    const raw = customInput().trim();
    if (!raw) return;
    let normalized = raw;
    if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
      normalized = `http://${normalized}`;
    }
    handleSelectActive(normalized);
    setCustomInput("");
    void testNode(normalized);
  }

  createEffect(
    () => true,
    () => {
      void testAll();
    },
  );

  return (
    <SettingsSection
      title={t("browser.solvers.title")}
      description={t("browser.solvers.description")}
      actions={
        <Button size="sm" variant="outline" disabled={props.disabled || testingAll()} onClick={() => void testAll()}>
          <Show when={testingAll()} fallback={<RefreshCw aria-hidden="true" />}>
            <LoaderCircle class="ui-animate-spin" aria-hidden="true" />
          </Show>
          {testingAll() ? t("browser.solvers.testing") : t("browser.solvers.testAll")}
        </Button>
      }
    >
      <ItemGroup class="settings-modal-card" surface="subtle" aria-label={t("browser.solvers.title")}>
        <For each={DEFAULT_SOLVER_NODES}>
          {(node) => {
            const test = () => nodeTests()[node.url];
            const isActive = () => activeUrl() === node.url;

            return (
              <Item>
                <ItemMedia class="browser-proxy-icon">
                  <Show when={isActive()} fallback={<Zap aria-hidden="true" />}>
                    <ShieldCheck aria-hidden="true" />
                  </Show>
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {node.label}
                    <Show when={node.tag === "primary"}>
                      <Badge variant="secondary">{t("browser.solvers.primary")}</Badge>
                    </Show>
                    <Show when={node.tag === "secondary"}>
                      <Badge variant="secondary">{t("browser.solvers.secondary")}</Badge>
                    </Show>
                  </ItemTitle>
                  <ItemDescription>{node.url}</ItemDescription>
                  <Show when={test()}>
                    {(res) => (
                      <div class="browser-proxy-probe-meta">
                        <Show
                          when={res().testing}
                          fallback={
                            <Show
                              when={res().online}
                              fallback={
                                <Badge variant="destructive-light">
                                  <CircleAlert aria-hidden="true" />
                                  {res().error ?? t("browser.solvers.offline")}
                                </Badge>
                              }
                            >
                              <Badge variant={(res().latencyMs ?? 0) < 50 ? "success-light" : "warning-light"}>
                                <Check aria-hidden="true" />
                                {t("browser.solvers.online")}
                                <Show when={res().latencyMs !== undefined}>
                                  {" · "}
                                  {t("browser.solvers.latency", { ms: res().latencyMs ?? 0 })}
                                </Show>
                              </Badge>
                            </Show>
                          }
                        >
                          <Badge variant="secondary">
                            <LoaderCircle class="ui-animate-spin" aria-hidden="true" />
                            {t("browser.solvers.testing")}
                          </Badge>
                        </Show>
                      </div>
                    )}
                  </Show>
                </ItemContent>
                <ItemActions>
                  <Show
                    when={isActive()}
                    fallback={
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={props.disabled || test()?.testing}
                        onClick={() => handleSelectActive(node.url)}
                      >
                        {t("browser.solvers.selectActive")}
                      </Button>
                    }
                  >
                    <Badge variant="success-light">
                      <Check aria-hidden="true" />
                      {t("browser.solvers.active")}
                    </Badge>
                  </Show>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={props.disabled || test()?.testing}
                    onClick={() => void testNode(node.url)}
                  >
                    <Show when={test()?.testing} fallback={<RefreshCw aria-hidden="true" />}>
                      <LoaderCircle class="ui-animate-spin" aria-hidden="true" />
                    </Show>
                    {t("browser.solvers.test")}
                  </Button>
                </ItemActions>
              </Item>
            );
          }}
        </For>
      </ItemGroup>

      <form
        class="browser-profiles-row"
        onSubmit={(event) => {
          event.preventDefault();
          handleAddCustom();
        }}
      >
        <Input
          class="browser-profiles-name"
          value={customInput()}
          placeholder={t("browser.solvers.customUrlPlaceholder")}
          aria-label={t("browser.solvers.customUrl")}
          onValueChange={(val) => setCustomInput(val)}
        />
        <Button type="submit" variant="outline" disabled={props.disabled || !customInput().trim()}>
          {t("browser.solvers.addCustom")}
        </Button>
      </form>
    </SettingsSection>
  );
}
