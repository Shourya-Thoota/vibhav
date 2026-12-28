#!/bin/bash
# Runs as root inside the vibhavgpt-ci VM (scripts/ci-runner/setup.sh copies it in). Idempotent.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -yq
apt-get install -yq ca-certificates curl git jq unzip zstd xz-utils build-essential python3 nftables gpg uidmap slirp4netns dbus-user-session

# Firewall. Lima's gateway 192.168.5.2 is the Mac itself; the home network is private address space. Jobs and their containers may reach
# the internet, their own Docker networks, and DNS on the gateway. Every other private, link-local, CGNAT (Tailscale) and multicast
# destination is dropped, IPv4 and IPv6. Replies on connections the Mac opened (Lima's SSH) are allowed.
cat > /etc/nftables.conf <<'NFT'
#!/usr/sbin/nft -f
table inet hostguard
flush table inet hostguard
table inet hostguard {
  set private4 { type ipv4_addr; flags interval; elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 } }
  set private6 { type ipv6_addr; flags interval; elements = { fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96 } }
  chain guard {
    oifname { "lo", "docker0" } accept
    oifname "br-*" accept
    ct state established,related accept
    ip daddr 192.168.5.2 meta l4proto { tcp, udp } th dport 53 accept
    ip daddr @private4 counter drop
    ip6 daddr @private6 counter drop
  }
  chain output { type filter hook output priority 0; policy accept; jump guard; }
  chain forward { type filter hook forward priority 0; policy accept; jump guard; }
}
NFT
systemctl enable --now nftables
nft -f /etc/nftables.conf
# Jobs run as `runner`: no sudo and no system Docker. Membership of the docker group would be root in all but name (a privileged
# container on the host network can delete the firewall above; tested 2026-12-14), so `runner` gets its own rootless Docker daemon
# instead. Its containers live in runner's user namespace: even --privileged cannot change the VM's firewall, and their traffic leaves
# through a runner-owned process that the firewall filters.
id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner
gpasswd -d runner docker 2>/dev/null || true
rm -f /etc/sudoers.d/runner
install -d -m 755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
echo "deb [arch=arm64 signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list
apt-get remove -yq docker.io >/dev/null 2>&1 || true
apt-get update -q
apt-get install -yq docker-ce docker-ce-cli containerd.io docker-ce-rootless-extras
systemctl disable --now docker.service docker.socket containerd.service
rm -f /var/run/docker.sock
# Ubuntu 24.04 limits unprivileged user namespaces with AppArmor; allow them for rootlesskit only (Docker's documented profile).
cat > /etc/apparmor.d/usr.bin.rootlesskit <<'AA'
abi <abi/4.0>,
include <tunables/global>
"/usr/bin/rootlesskit" flags=(unconfined) {
  userns,
  include if exists <local/usr.bin.rootlesskit>
}
AA
apparmor_parser -r /etc/apparmor.d/usr.bin.rootlesskit
loginctl enable-linger runner
uid=$(id -u runner)
until [ -d /run/user/$uid ]; do sleep 1; done
if [ ! -S /run/user/$uid/docker.sock ]; then
  sudo -u runner XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus dockerd-rootless-setuptool.sh install --skip-iptables
fi
sudo -u runner XDG_RUNTIME_DIR=/run/user/$uid systemctl --user enable docker

# A 2 GiB swap file on the VM's own disk: the frontend build peaks at about 2 GiB beside the runner's own processes, more than the
# 3 GiB of memory holds (the kernel killed it on the first real run, 2026-12-14). The memory and CPU limits are unchanged.
if ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
  [ -f /swapfile ] || { fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; }
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' > /etc/sysctl.d/90-ci-swap.conf
sysctl -q -p /etc/sysctl.d/90-ci-swap.conf

# Node 22 (checksum verified) for Playwright's system dependencies.
if [ ! -x /opt/node22/bin/node ]; then
  cd /tmp
  sums=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)
  v=$(grep -oE 'node-v[0-9.]+-linux-arm64.tar.xz' <<<"$sums" | head -1)
  curl -fsSLO "https://nodejs.org/dist/latest-v22.x/$v"
  grep " $v\$" <<<"$sums" | sha256sum -c -
  mkdir -p /opt/node22 && tar -xJf "$v" -C /opt/node22 --strip-components=1 && rm "$v"
fi
PATH=/opt/node22/bin:$PATH npx -y playwright@1.55.1 install-deps chromium firefox webkit
# Google Chrome stable from Google's signed apt repository, at /usr/bin/google-chrome like GitHub's runner images.

install -d -m 755 /etc/apt/keyrings
curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor --yes -o /etc/apt/keyrings/google-chrome.gpg
echo "deb [arch=arm64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list
apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq google-chrome-stable
/usr/bin/google-chrome --version
echo PROVISIONED
