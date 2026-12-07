#!/usr/bin/env bash
# Sets up (or updates) the LetsMeet Telegram bot on a Google Cloud e2-micro VM (Debian).
# Run from inside the cloned repo:   bash deploy/gcp-setup.sh
# Safe to run again: it pulls the latest code, reinstalls packages and restarts the bot.
# See deploy/google-cloud.md for the full guide.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="$(id -un)"
SERVICE=letsmeet
UNIT=/etc/systemd/system/$SERVICE.service

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

if [ "$RUN_USER" = "root" ]; then
  echo "Run this as your normal user (it uses sudo when needed), not as root." >&2
  exit 1
fi

# 1. Swap: e2-micro has 1 GB RAM, and npm ci can run out of memory without it.
# (swapon lives in /sbin, which isn't on a normal user's PATH, so check /proc/swaps instead.)
if [ "$(tail -n +2 /proc/swaps | wc -l)" -eq 0 ]; then
  say "Adding a 1 GB swap file"
  if [ ! -f /swapfile ]; then
    sudo fallocate -l 1G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile >/dev/null
  fi
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# 2. System packages (build tools are a fallback in case better-sqlite3 has to compile).
say "Installing system packages"
sudo apt-get update -qq
sudo apt-get install -y -qq git curl ca-certificates build-essential python3 >/dev/null

# 3. Node.js 22 or newer.
NODE_MAJOR=0
if command -v node >/dev/null; then NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"; fi
if [ "$NODE_MAJOR" -lt 22 ]; then
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
echo "node $(node -v), npm $(npm -v)"

# 4. Latest code.
cd "$APP_DIR"
if [ -d .git ]; then
  say "Pulling the latest code"
  git pull --ff-only
fi

# 5. Packages.
say "Installing npm packages (takes a few minutes on e2-micro)"
npm ci --no-audit --no-fund

# 6. Settings. .env is never committed; it lives only on this VM.
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  say "Created .env from .env.example"
fi
if ! grep -Eq '^TELEGRAM_BOT_TOKEN=.+' .env; then
  echo
  echo "Now fill in your settings:   nano $APP_DIR/.env"
  echo "  TELEGRAM_BOT_TOKEN=...   (required, from @BotFather)"
  echo "  GEMINI_API_KEY=...       (or set LLM_PROVIDER=auto to run without one)"
  echo "  DEFAULT_TZ=Asia/Singapore"
  echo "Then run this script again:  bash $APP_DIR/deploy/gcp-setup.sh"
  exit 0
fi

# 7. systemd service: starts on boot, restarts if it crashes. The app reads .env itself.
say "Installing the $SERVICE service"
sudo tee "$UNIT" >/dev/null <<EOF
[Unit]
Description=LetsMeet Telegram bot
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v npm) start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1
sudo systemctl restart "$SERVICE"

sleep 5
say "Done. Bot status:"
sudo systemctl --no-pager --lines=15 status "$SERVICE" || true
echo
echo "Live logs:  journalctl -u $SERVICE -f"
echo "Update:     bash $APP_DIR/deploy/gcp-setup.sh"
