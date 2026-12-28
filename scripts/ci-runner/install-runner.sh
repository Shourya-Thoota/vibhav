#!/bin/bash
# Runs as root inside the VM: bash install-runner.sh VERSION SHA256 < registration-token
# One runner, for this repository only. The one-hour registration token arrives on stdin and is not stored; the runner keeps only its
# own credential, which lets it take this repository's jobs and nothing else.
set -euo pipefail
V=$1; SHA=$2; read -r TOKEN
URL=https://github.com/Shourya-Thoota/vibhavos-private
d=/home/runner/actions-runner
f=actions-runner-linux-arm64-$V.tar.gz
cd /home/runner
[ -f $f ] || sudo -u runner curl -fsSLO https://github.com/actions/runner/releases/download/v$V/$f
echo "$SHA  $f" | sha256sum -c -
# After every job (the runner's rootless Docker): remove stopped containers, unused networks and volumes, and the job's temporary files. The PostgreSQL image stays
# cached. The workspace itself is cleaned by actions/checkout at the start of the next job.
install -d -o runner -m 755 /home/runner/hooks
cat > /home/runner/hooks/job-completed.sh <<'HOOK'
#!/bin/bash
docker container prune -f >/dev/null 2>&1 || true
docker network prune -f >/dev/null 2>&1 || true
docker volume prune -f >/dev/null 2>&1 || true
[ -n "${RUNNER_TEMP:-}" ] && find "$RUNNER_TEMP" -mindepth 1 -delete 2>/dev/null || true
HOOK
chown runner /home/runner/hooks/job-completed.sh; chmod 755 /home/runner/hooks/job-completed.sh
if [ ! -f $d/.runner ]; then
  sudo -u runner mkdir -p $d
  sudo -u runner tar -xzf $f -C $d
  $d/bin/installdependencies.sh >/dev/null
  sudo -u runner $d/config.sh --unattended --url $URL --token "$TOKEN" --name vibhavgpt-mac-vm --labels vibhavgpt-ci --work _work --replace
  uid=$(id -u runner)
  # The runner's own rootless Docker daemon (provision.sh), and the clean-up after every job.
  printf '%s\n' "XDG_RUNTIME_DIR=/run/user/$uid" "DOCKER_HOST=unix:///run/user/$uid/docker.sock" \
    "ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/home/runner/hooks/job-completed.sh" | sudo -u runner tee -a $d/.env >/dev/null
  (cd $d && ./svc.sh install runner && ./svc.sh start)
fi
echo RUNNER_INSTALLED
