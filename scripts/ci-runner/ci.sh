#!/bin/bash
# VibhavGPT CI on the maintainer's Mac. Usage: ci <command>   (scripts/ci-runner/ci.sh; `ci install` puts it at ~/.vibhavgpt-ci/ci)
#   setup     build the VM and register its one runner (first time, or to rebuild)
#   enable    start watching GitHub: the VM starts when CI work is waiting and stops after 5 idle minutes
#   disable   stop watching and stop the VM (queued jobs wait until CI is enabled again)
#   start     start the VM now        stop   stop the VM now
#   status    the VM, the runner, waiting and running CI, and whether watching is on
#   logs      the start/stop log
# Watching is never turned on at login or boot: run `ci enable` when you want CI.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
REPO=Shourya-Thoota/vibhavos-private VM=vibhavgpt-ci LABEL=com.vibhavgpt.ci-runner
DIR=$HOME/.vibhavgpt-ci LOG=$HOME/Library/Logs/vibhavgpt-ci.log
here=$(cd "$(dirname "$0")" && pwd)
domain="gui/$(id -u)"

install_files() {
  install -d "$DIR"
  install -m 755 "$here/on-demand.sh" "$DIR/on-demand.sh"
  install -m 755 "$here/ci.sh" "$DIR/ci"
  cp "$here/provision.sh" "$here/install-runner.sh" "$here/com.vibhavgpt.ci-runner.plist" "$DIR/"
  sed -e "s|__HOME__|$HOME|g" -e "s|__DIR__|$DIR|g" "$here/com.vibhavgpt.ci-runner.plist" > "$DIR/$LABEL.plist"
}

case "${1:-status}" in
  install) install_files; echo "Installed: $DIR/ci (add an alias: alias ci=$DIR/ci)";;
  setup)
    install_files
    command -v limactl >/dev/null || brew install lima
    if ! limactl list -q | grep -qx "$VM"; then
      # Limits agreed with the owner (2026-12-14): 2 CPUs, 3 GiB memory, 30 GiB disk. Never raise them without the owner's approval.
      # Plain mode: no folders from the Mac, no port forwarding, no SSH agent forwarding. Apple Virtualization, ARM64 Ubuntu 24.04.
      limactl create --name="$VM" --tty=false --vm-type=vz --plain --mount-none --rosetta=false --cpus=2 --memory=3 --disk=30 \
        --set='.ssh.forwardAgent=false | .ssh.forwardX11=false' template:ubuntu-24.04
    fi
    limactl list --format '{{.Status}}' "$VM" | grep -q Running || limactl start "$VM"
    limactl copy "$here/provision.sh" "$VM:/tmp/provision.sh"
    limactl shell "$VM" -- sudo bash /tmp/provision.sh
    release=$(gh api repos/actions/runner/releases/latest)
    version=$(jq -r .tag_name <<<"$release" | sed 's/^v//')
    sha=$(jq -r .body <<<"$release" | grep -oE "BEGIN SHA linux-arm64 -->[0-9a-f]{64}" | grep -oE "[0-9a-f]{64}")
    [ -n "$sha" ] || { echo "No linux-arm64 checksum in the runner release notes"; exit 1; }
    limactl copy "$here/install-runner.sh" "$VM:/tmp/install-runner.sh"
    # The one-hour registration token goes over stdin, never onto a command line or the screen.
    gh api -X POST "repos/$REPO/actions/runners/registration-token" -q .token | limactl shell "$VM" -- sudo bash /tmp/install-runner.sh "$version" "$sha"
    limactl stop "$VM"
    echo "Ready. Run: ci enable";;
  enable)
    [ -f "$DIR/$LABEL.plist" ] || install_files
    launchctl bootout "$domain/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$domain" "$DIR/$LABEL.plist"
    echo "CI enabled until you run 'ci disable' or log out: the VM starts when work is waiting and stops after 5 idle minutes.";;
  disable)
    launchctl bootout "$domain/$LABEL" 2>/dev/null || true
    limactl stop "$VM" >/dev/null 2>&1 || true
    echo "CI disabled and the VM stopped. Waiting jobs stay queued until 'ci enable'.";;
  start) limactl start "$VM" >/dev/null && echo "VM started";;
  stop) limactl stop "$VM" >/dev/null && echo "VM stopped";;
  status)
    echo "Watching:  $(launchctl print "$domain/$LABEL" >/dev/null 2>&1 && echo on || echo off)"
    echo "VM:        $(limactl list --format '{{.Status}} ({{.CPUs}} CPUs, {{.Memory}} bytes memory, {{.Disk}} bytes disk)' "$VM" 2>/dev/null || echo missing)"
    echo "Runner:    $(gh api "repos/$REPO/actions/runners" -q '.runners[] | "\(.name) \(.status)\(if .busy then " busy" else "" end)"' 2>/dev/null || echo unknown)"
    echo "Waiting:   $(gh api "repos/$REPO/actions/runs?status=queued" -q .total_count 2>/dev/null || echo ?) run(s)"
    echo "Running:   $(gh api "repos/$REPO/actions/runs?status=in_progress" -q .total_count 2>/dev/null || echo ?) run(s)";;
  logs) tail -n "${2:-30}" "$LOG" 2>/dev/null || echo "No log yet";;
  *) sed -n '2,10p' "$0"; exit 1;;
esac
