import { type ChildProcess, type ExecFileException, execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { Deferred, Effect, Fiber, Schema } from "effect";

class ProcessTreeFailed extends Schema.TaggedError<ProcessTreeFailed>()("ProcessTreeFailed", {
  cause: Schema.Defect(),
}) {}

const logger = createOpenBotLogger("windows-process-tree");

const TASKKILL_PROCESS_NOT_FOUND_EXIT_CODE = 128;

const stoppingTrees = new WeakMap<ChildProcess, Deferred.Deferred<void, ProcessTreeFailed>>();

const taskkillTree = (pid: number) =>
  Effect.tryPromise({
    try: () =>
      new Promise<ExecFileException | null>((resolve) =>
        execFile(
          win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
          ["/pid", String(pid), "/T", "/F"],
          { windowsHide: true },
          (error) => resolve(error),
        ),
      ),
    catch: (cause) => new ProcessTreeFailed({ cause }),
  });

export const stopWindowsProcessTree = Effect.fn("WindowsProcessTree.stop")(function* (child: ChildProcess) {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const running = stoppingTrees.get(child);
  if (running) return yield* Deferred.await(running);
  const done = Deferred.makeUnsafe<void, ProcessTreeFailed>();
  stoppingTrees.set(child, done);
  yield* stopTree(child, pid).pipe(
    Effect.onExit((exit) =>
      Effect.andThen(
        Effect.sync(() => stoppingTrees.delete(child)),
        Deferred.done(done, exit),
      ),
    ),
  );
}, Effect.uninterruptible);

const stopTree = Effect.fn("WindowsProcessTree.stopTree")(function* (child: ChildProcess, pid: number) {
  const exited = yield* Effect.forkChild(
    Effect.callback<void>((resume) => {
      const onExit = () => {
        child.off("exit", onExit);
        resume(Effect.void);
      };
      child.once("exit", onExit);
      return Effect.sync(() => child.off("exit", onExit));
    }),
    { startImmediately: true },
  );
  const failure = yield* taskkillTree(pid);
  if (
    failure &&
    failure.code !== TASKKILL_PROCESS_NOT_FOUND_EXIT_CODE &&
    child.exitCode === null &&
    child.signalCode === null
  ) {
    const again = yield* taskkillTree(pid);
    if (again && child.exitCode === null && child.signalCode === null)
      logger.warn("taskkill did not stop a process tree.", { pid, code: again.code ?? null });
  }
  yield* Effect.try({
    try: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    },
    catch: (cause) => new ProcessTreeFailed({ cause }),
  });
  yield* Fiber.join(exited);
});

/**
 * Traverses Linux /proc/<pid>/task/<pid>/children recursively to discover all descendant PIDs.
 */
function getPosixDescendantPids(rootPid: number): number[] {
  const descendants: number[] = [];
  const queue = [rootPid];
  const seen = new Set<number>([rootPid]);

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    let childPids: number[] = [];
    if (process.platform === "linux") {
      try {
        const content = readFileSync(`/proc/${current}/task/${current}/children`, "utf8").trim();
        if (content) {
          childPids = content
            .split(/\s+/u)
            .map(Number)
            .filter((n) => Number.isInteger(n) && n > 0);
        }
      } catch {
        // Process might have exited or /proc entry unreadable
      }
    }
    for (const childPid of childPids) {
      if (!seen.has(childPid)) {
        seen.add(childPid);
        descendants.push(childPid);
        queue.push(childPid);
      }
    }
  }
  return descendants;
}

/**
 * Signals all descendant processes on POSIX in reverse order to ensure clean tree termination.
 */
function killPosixProcessTree(rootPid: number, signal: NodeJS.Signals, trackedPids?: Set<number>): Set<number> {
  const allPids = trackedPids ?? new Set<number>();
  for (const pid of getPosixDescendantPids(rootPid)) {
    allPids.add(pid);
  }
  for (const pid of Array.from(allPids)) {
    for (const childPid of getPosixDescendantPids(pid)) {
      allPids.add(childPid);
    }
  }
  for (const pid of Array.from(allPids).reverse()) {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already terminated
    }
  }
  try {
    process.kill(rootPid, signal);
  } catch {
    // Process already terminated
  }
  return allPids;
}

/**
 * Ends a provider process and waits for it to exit. On Windows it stops the whole tree. On POSIX it
 * sends SIGTERM to the process and all descendants, then SIGKILL when still running after 2 seconds.
 */
export const endProcessTree = Effect.fn("ProcessTree.end")(function* (child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") return yield* stopWindowsProcessTree(child);
  const pid = child.pid;
  yield* Effect.callback<void>((resume) => {
    const trackedPids = new Set<number>();
    const forceKill = setTimeout(() => {
      if (child.exitCode === null) {
        killPosixProcessTree(pid, "SIGKILL", trackedPids);
      }
    }, 2_000);
    const exited = () => {
      clearTimeout(forceKill);
      killPosixProcessTree(pid, "SIGKILL", trackedPids);
      resume(Effect.void);
    };
    child.once("exit", exited);
    killPosixProcessTree(pid, "SIGTERM", trackedPids);
    return Effect.sync(() => {
      clearTimeout(forceKill);
      child.off("exit", exited);
    });
  });
});

/**
 * Stops a process that may run under `cmd.exe`, such as a sign-in through a `.cmd` launcher, and
 * does not wait for it. Elsewhere SIGTERM goes to the process and all its descendants.
 */
export const stopProcessTree = Effect.fn("ProcessTree.stop")(function* (child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") yield* stopWindowsProcessTree(child);
  else if (child.pid !== undefined) {
    const pid = child.pid;
    yield* Effect.try({
      try: () => killPosixProcessTree(pid, "SIGTERM"),
      catch: (cause) => new ProcessTreeFailed({ cause }),
    });
  }
});
