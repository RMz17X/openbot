import type { ComputerUsePermissionApp, MacPermissionId } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import type { NativeImage } from "electron";
import { causeHelpers } from "../backend/effect-boundary";
import { applicationBundleName } from "./computer-use-permission-app";

export interface PermissionHelpWindow {
  show(): void;
  close(): void;
  isDestroyed(): boolean;
  on(event: "closed", listener: () => void): unknown;
  readonly webContents: { id: number };
}

/**
 * A no-op permission help window that satisfies `PermissionHelpWindow` for a server build with no screen.
 */
export function createNoopPermissionHelpWindow(): PermissionHelpWindow {
  let destroyed = false;
  return {
    show: () => {},
    close: () => {
      destroyed = true;
    },
    isDestroyed: () => destroyed,
    on: () => () => {},
    webContents: { id: -1 },
  };
}

/**
 * The part of a sender the drag uses. A real `WebContents` answers all of it, and naming only this
 * much keeps the sender check testable without an assertion.
 */
export interface PermissionAppDragSender {
  readonly id: number;
  startDrag(item: { file: string; icon: NativeImage | string }): void;
}

export interface ComputerUsePermissionHelpWindowOptions<W extends PermissionHelpWindow = PermissionHelpWindow> {
  createWindow: () => W;
  loadWindow: (window: W, permission: MacPermissionId, sunshine: boolean) => Promise<void>;
  bundlePath: () => string | null;
  bundleIcon: (path: string) => Promise<NativeImage | string>;
  revealPath: (path: string) => void;
}

/**
 * One window, reopened for whichever permission the user asked for.
 *
 * System Settings takes the front when it opens, which leaves the panel that asked for the grant
 * behind it. The steps have to be somewhere the user can still see, so they are here.
 *
 * Every `open` takes a generation. A user who presses one row and then the other while the first
 * load is still running would otherwise end with the window showing the permission they left: the
 * older call finds the generation moved and stops before it shows anything.
 */
export class ComputerUsePermissionHelpWindowController<W extends PermissionHelpWindow = PermissionHelpWindow> {
  readonly #options: ComputerUsePermissionHelpWindowOptions<W>;
  #window: W | null = null;
  #generation = 0;
  #sunshineAppPath: string | null = null;

  constructor(options: ComputerUsePermissionHelpWindowOptions<W>) {
    this.#options = options;
  }

  get open(): boolean {
    return this.#window !== null && !this.#window.isDestroyed();
  }

  readonly show = Effect.fn("PermissionHelpWindow.show")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    permission: MacPermissionId,
    sunshineAppPath?: string,
  ): Effect.fn.Return<void, PermissionHelpFailed> {
    const generation = ++this.#generation;
    const window = this.#ensureWindow();
    this.#sunshineAppPath = sunshineAppPath ?? null;
    yield* helpCall(() => this.#options.loadWindow(window, permission, sunshineAppPath !== undefined));
    if (generation !== this.#generation || window.isDestroyed()) return;
    window.show();
  }).bind(this);

  readonly permissionApp = Effect.fn("PermissionHelpWindow.permissionApp")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    senderId?: number,
  ): Effect.fn.Return<ComputerUsePermissionApp | null> {
    const path = this.#bundlePath(senderId);
    if (!path) return null;
    const icon = yield* helpCall(() => this.#options.bundleIcon(path)).pipe(Effect.orElseSucceed(() => null));
    return {
      name: applicationBundleName(path),
      iconDataUrl: typeof icon === "string" ? icon : (icon?.toDataURL() ?? null),
    };
  }).bind(this);

  readonly startDrag = Effect.fn("PermissionHelpWindow.startDrag")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    sender: PermissionAppDragSender,
  ): Effect.fn.Return<void, PermissionHelpFailed> {
    if (sender.id !== this.#rendererId)
      return yield* new PermissionHelpFailed({
        cause: new Error("The Computer Use drag must start in the help window."),
      });
    const generation = this.#generation;
    const path = this.#bundlePath(sender.id);
    if (!path)
      return yield* new PermissionHelpFailed({ cause: new Error(sourceText("error.computerUse.noAppToDrag")) });
    const icon = yield* helpCall(() => this.#options.bundleIcon(path));
    if (generation !== this.#generation || sender.id !== this.#rendererId) {
      return yield* new PermissionHelpFailed({
        cause: new Error(sourceText("error.computerUse.helpWindowChanged")),
      });
    }
    sender.startDrag({ file: path, icon });
  }).bind(this);

  reveal(senderId?: number): void {
    const path = this.#bundlePath(senderId);
    if (!path) throw new Error(sourceText("error.computerUse.noAppToShow"));
    this.#options.revealPath(path);
  }

  #bundlePath(senderId?: number): string | null {
    return senderId === this.#rendererId && this.#sunshineAppPath ? this.#sunshineAppPath : this.#options.bundlePath();
  }

  get #rendererId(): number | null {
    return this.#window && !this.#window.isDestroyed() ? this.#window.webContents.id : null;
  }

  close(): void {
    this.#generation += 1;
    const window = this.#window;
    this.#window = null;
    this.#sunshineAppPath = null;
    if (window && !window.isDestroyed()) window.close();
  }

  #ensureWindow(): W {
    if (this.#window && !this.#window.isDestroyed()) return this.#window;
    const window = this.#options.createWindow();
    this.#window = window;
    window.on("closed", () => {
      if (this.#window === window) this.#window = null;
    });
    return window;
  }
}

export class PermissionHelpFailed extends Schema.TaggedError<PermissionHelpFailed>()("PermissionHelpFailed", {
  cause: Schema.Defect(),
}) {}

const { io: helpCall } = causeHelpers(PermissionHelpFailed);
