/**
 * Command safety checks to prevent destructive or host-freezing operations.
 * ASD-STE100 Simplified Technical English.
 */

export const PROHIBITED_ROOT_SCAN_MESSAGE =
  "Scanning the root filesystem (/) is prohibited. Restrict search queries to the workspace or project directory.";

/**
 * Tokens representing virtual or root system directories that must not be recursively traversed.
 */
const FORBIDDEN_ROOT_PATHS = new Set(["/", "//", "/proc", "/proc/", "/sys", "/sys/", "/dev", "/dev/"]);

function normalizePathToken(rawToken: string): string {
  return rawToken.replace(/^["']|["']$/gu, "").trim();
}

function isForbiddenRootTarget(token: string): boolean {
  const normalized = normalizePathToken(token);
  if (FORBIDDEN_ROOT_PATHS.has(normalized)) {
    return true;
  }
  // Also block paths like /proc/something or /sys/something when targeted directly
  if (normalized.startsWith("/proc/") || normalized.startsWith("/sys/") || normalized.startsWith("/dev/")) {
    return true;
  }
  return false;
}

/**
 * Strips wrappers such as sudo, nohup, nice, time, exec, xargs from the command start.
 */
function stripCommandWrappers(command: string): string {
  let cleaned = command.trim();
  const wrappers = [/^(?:sudo|nohup|nice|time|exec|xargs)\s+/u, /^env\s+(?:\w+=\S+\s+)*/u];
  let changed = true;
  while (changed) {
    changed = false;
    for (const wrapper of wrappers) {
      if (wrapper.test(cleaned)) {
        cleaned = cleaned.replace(wrapper, "").trim();
        changed = true;
      }
    }
  }
  return cleaned;
}

/**
 * Checks whether a single command segment attempts to scan the root filesystem.
 */
function isSegmentProhibited(segment: string): boolean {
  const unwrapped = stripCommandWrappers(segment);
  if (!unwrapped) return false;

  // Check nested shell invocations: bash -c "...", sh -c "...", zsh -c "..."
  const shellExecMatch = /^(?:bash|sh|zsh)\s+-[a-zA-Z]*c\s+["'](.*)["']$/u.exec(unwrapped);
  if (shellExecMatch?.[1]) {
    if (isProhibitedRootScanCommand(shellExecMatch[1])) {
      return true;
    }
  }

  const tokens = unwrapped.split(/\s+/u);
  const binary = tokens[0]?.toLowerCase() ?? "";

  if (binary === "find") {
    // find [flags] [path...] [expression]
    // General find flags preceding search paths: -H, -L, -P, -D, -O<n>
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) continue;
      // Skip global find flags before path argument
      if (/^-[HLPDO][0-9]*$/u.test(token)) {
        continue;
      }
      // If we encounter an expression switch (e.g. -name, -type, -maxdepth) before any path,
      // POSIX find defaults to '.' which is safe.
      if (token.startsWith("-")) {
        break;
      }
      // Check if this path argument is a prohibited root path
      if (isForbiddenRootTarget(token)) {
        return true;
      }
    }
    return false;
  }

  if (binary === "rg" || binary === "ripgrep" || binary === "ag") {
    // ripgrep / silver searcher recursive search across root
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) continue;
      if (token.startsWith("-")) {
        // Skip flag and its value if flag takes an argument
        if (["-g", "--glob", "-t", "--type", "-m", "--max-count"].includes(token) && i + 1 < tokens.length) {
          i++;
        }
        continue;
      }
      if (isForbiddenRootTarget(token)) {
        return true;
      }
    }
    return false;
  }

  if (binary === "grep" || binary === "egrep" || binary === "fgrep") {
    const isRecursive = tokens.slice(1).some((t) => /^-[a-zA-Z]*[rR]/u.test(t) || t === "--recursive");
    if (isRecursive) {
      for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i];
        if (!token) continue;
        if (token.startsWith("-")) continue;
        if (isForbiddenRootTarget(token)) {
          return true;
        }
      }
    }
    return false;
  }

  if (binary === "fd" || binary === "fdfind") {
    // fd [flags] [pattern] [path]
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) continue;
      if (token.startsWith("-")) continue;
      if (isForbiddenRootTarget(token)) {
        return true;
      }
    }
    return false;
  }

  return false;
}

/**
 * Evaluates whether an arbitrary shell command contains a prohibited root filesystem scan.
 */
export function isProhibitedRootScanCommand(command: string | null | undefined): boolean {
  if (!command || typeof command !== "string") return false;

  // Split on command separators: ;, &&, ||, |, &, newline
  const segments = command.split(/[\n;&|]+/gu);
  for (const segment of segments) {
    if (isSegmentProhibited(segment.trim())) {
      return true;
    }
  }

  return false;
}
