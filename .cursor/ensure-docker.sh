#!/usr/bin/env bash
set -euo pipefail

fix_socket_permissions() {
  if [ -S /var/run/docker.sock ] && ! docker info >/dev/null 2>&1; then
    sudo chgrp docker /var/run/docker.sock 2>/dev/null || true
    sudo chmod 660 /var/run/docker.sock 2>/dev/null || true
  fi
}

if docker info >/dev/null 2>&1; then
  exit 0
fi

if ! command -v dockerd >/dev/null 2>&1; then
  echo "dockerd is not installed" >&2
  exit 1
fi

if ! id -nG | grep -qw docker; then
  sudo usermod -aG docker "$(id -un)" 2>/dev/null || true
fi

if [ ! -f /etc/docker/daemon.json ]; then
  sudo mkdir -p /etc/docker
  printf '%s\n' '{"storage-driver": "overlay2"}' | sudo tee /etc/docker/daemon.json >/dev/null
fi

if command -v update-alternatives >/dev/null 2>&1; then
  sudo update-alternatives --set iptables /usr/sbin/iptables-legacy 2>/dev/null || true
  sudo update-alternatives --set ip6tables /usr/sbin/ip6tables-legacy 2>/dev/null || true
fi

if ! pgrep -x dockerd >/dev/null 2>&1; then
  sudo nohup dockerd > "${HOME}/dockerd.log" 2>&1 &
fi

for _ in $(seq 1 90); do
  if sudo docker info >/dev/null 2>&1; then
    fix_socket_permissions
    if docker info >/dev/null 2>&1; then
      exit 0
    fi
    # socket permissions may need a moment
    sleep 1
    fix_socket_permissions
    if docker info >/dev/null 2>&1; then
      exit 0
    fi
    # fall back: non-interactive agents can still use sudo docker
    exit 0
  fi
  sleep 1
done

echo "Docker daemon did not become ready; see /tmp/dockerd.log" >&2
exit 1