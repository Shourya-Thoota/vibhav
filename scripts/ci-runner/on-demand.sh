#!/bin/bash
# Runs on the Mac every minute while CI is enabled (`ci enable`; launchd, never at login). Starts the CI VM when a VibhavGPT workflow run is waiting or running, and stops it once
# nothing has been waiting or running for IDLE_MIN minutes. Reads job status with the Mac's own `gh` sign-in; no credential enters the VM.
set -uo pipefail
export PATH=/opt/homebrew/bin:/usr/bin:/bin
REPO=Shourya-Thoota/vibhavos-private VM=vibhavgpt-ci IDLE_MIN=${IDLE_MIN:-5}
STATE=$HOME/.lima/$VM/last-ci-activity
log() { echo "$(date '+%F %T') $*"; }
active=$( { gh api "repos/$REPO/actions/runs?status=queued&per_page=20" -q '.total_count'; gh api "repos/$REPO/actions/runs?status=in_progress&per_page=20" -q '.total_count'; } 2>/dev/null | awk '{s+=$1} END {print s+0}')
running=$(limactl list --format '{{.Status}}' "$VM" 2>/dev/null)
if [ "${active:-0}" -gt 0 ]; then
  touch "$STATE"
  [ "$running" = Running ] || { log "CI work waiting: starting $VM"; limactl start "$VM" >/dev/null 2>&1 && log started; }
elif [ "$running" = Running ]; then
  busy=$(gh api "repos/$REPO/actions/runners" -q '[.runners[] | select(.busy)] | length' 2>/dev/null || echo 1)
  if [ "$busy" = 0 ] && [ -z "$(find "$STATE" -mmin -"$IDLE_MIN" 2>/dev/null)" ]; then log "idle ${IDLE_MIN}m: stopping $VM"; limactl stop "$VM" >/dev/null 2>&1 && log stopped; fi
fi
