# Fork Sync Health Audit — 2026-12-01

Scope: `openbot-fork` worktree, branch `sync/upstream-0.81.1`. Read-only audit; no code changed.

## Verdict

Sync pipeline: **lancar**. Backup channel: **berisiko**. Efficiency of the fork diff: **sehat**.

## Findings

| # | Area | Status | Evidence |
|---|------|--------|----------|
| 1 | Upstream sync freshness | OK | merge-base `aa6570d77` (2026-11-30). Behind only **49** commits; upstream HEAD `25a10cf3e` (2026-12-01). |
| 2 | Merge conflict surface | OK (small) | `git merge-tree --write-tree HEAD origin/main`: exactly **2 content conflicts** — `.github/workflows/ci.yml`, `src/main/application-services.ts`. Everything else auto-merges. |
| 3 | Local divergence size | OK | ahead 84 = 74 non-merge commits + 10 upstream merges. Diff vs merge-base: 310 files, +10,296 / −17,283. Net negative → fork trims more than it adds (CI trimming, debloat). |
| 4 | Working tree | OK | `git status --porcelain` = 0 entries. No conflict markers in tracked text files. |
| 5 | Remote backup | **RISK** | `fork/main` (github.com/RMz17X/openbot) = `5f29dd024d77`, dated 2026-11-16. **2556 commits behind local HEAD** (2590 behind origin/main). All fork-local work exists only in this worktree's `.git`. |
| 6 | Stale stash | minor | `stash@{0}: On main: openbotx-rebrand-20261115` — 2+ weeks old, unreviewed. |
| 7 | Repo weight | OK | `.git` = 352 MB, consistent with upstream history + 10 merge points. No bloat signal. |

## Detail

### Conflict 1 — `.github/workflows/ci.yml`
Fork deliberately strips CI (−164 lines vs upstream: hosted-runner jobs, broad checks). Upstream edited the same regions this cycle. Resolution is a repeat of the established pattern: keep the fork's trimmed workflow, re-apply only upstream changes that matter to the fork's build.

### Conflict 2 — `src/main/application-services.ts`
Fork version 4913 lines vs upstream 4892; fork carries local service wiring (atomic model-only provider change, memory-guard fixes). Upstream touched adjacent service registration. Manual merge, low blast radius — file is main-process composition root.

### Efficiency of the fork diff
The 74 local commits are dominated by perf work already merged into the branch: compositor-only renderer motion (150–200 ms window), DB write-sync optimization, telemetry queue pruning, blur→opacity/transform swaps, CDP runtime leak purge. Direction matches the zero-tolerance bottleneck standard. No bottleneck scan of new upstream code yet — the 49 incoming commits have not been reviewed for N+1 / blocking-timeout patterns.

## Recommended actions (in order)

1. **Back up the fork now.** Push `sync/upstream-0.81.1` to `fork` remote (or at minimum a `backup/20261201` branch). Push authority is the Operator's per policy — ask before executing.
2. **Merge `origin/main`** (49 commits). Only 2 conflicts, both known-pattern. Do it in this worktree, commit locally, no push to `origin`.
3. **Resolve the stale stash** `openbotx-rebrand-20261115`: inspect, then drop or convert to a branch.
4. During the merge review, scan the 49 incoming commits for bottleneck patterns (per AGENTS.md auto-fix rule) — flag, don't silently skip.

## Unverified

- CI status of the fork repo on GitHub (not queried; would need `gh` auth check).
- Whether `fork/main` staleness is intentional ( Operator may treat the worktree as the source of truth).
