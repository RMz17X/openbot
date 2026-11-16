#!/usr/bin/env bash
# Watchdog script to detect and terminate orphaned or runaway agent child processes.
# ASD-STE100 Simplified Technical English.

set -euo pipefail

DRY_RUN="${1:-}"

echo "[Watchdog] Inspecting orphaned child processes (PPID 1)..."

# Find processes whose parent is PID 1 running find targeting root or excessive CPU scans
ORPHANED_PIDS=$(ps -eo pid,ppid,args --no-headers | awk '
  $2 == 1 && ($3 ~ /find$/ || $3 ~ /rg$/ || $3 ~ /grep$/) && ($0 ~ / \// || $0 ~ / -iname / || $0 ~ / -name /) {
    print $1
  }
')

if [ -z "${ORPHANED_PIDS}" ]; then
  echo "[Watchdog] No runaway orphaned processes detected."
  exit 0
fi

for PID in ${ORPHANED_PIDS}; do
  CMD=$(ps -p "${PID}" -o args= 2>/dev/null || true)
  if [ -n "${CMD}" ]; then
    echo "[Watchdog] Detected runaway orphan PID ${PID}: ${CMD}"
    if [ "${DRY_RUN}" = "--dry-run" ]; then
      echo "[Watchdog] Dry run: would send SIGTERM then SIGKILL to PID ${PID}"
    else
      echo "[Watchdog] Sending SIGTERM to PID ${PID}..."
      kill -TERM "${PID}" 2>/dev/null || true
      sleep 1
      if kill -0 "${PID}" 2>/dev/null; then
        echo "[Watchdog] PID ${PID} still running, sending SIGKILL..."
        kill -9 "${PID}" 2>/dev/null || true
      fi
      echo "[Watchdog] PID ${PID} terminated."
    fi
  fi
done

echo "[Watchdog] Finished scan."
