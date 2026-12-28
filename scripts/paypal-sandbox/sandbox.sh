#!/usr/bin/env bash
# An isolated PayPal sandbox stack on this machine: a throwaway PostgreSQL cluster (localhost only, port 54329), the API on port 3001
# and the web app on port 5173, configured only from ~/.vibhavgpt-paypal-sandbox/sandbox.env. The repository's .env is never read
# (DOTENV_CONFIG_PATH points at sandbox.env), so no production database, key or variable can be picked up. Nothing is hosted or bought.
#
#   scripts/paypal-sandbox/sandbox.sh init      create the sandbox folder, sandbox.env template and database cluster
#   scripts/paypal-sandbox/sandbox.sh db-start  start the database (db-stop stops it)
#   scripts/paypal-sandbox/sandbox.sh migrate   apply every migration (app and sign-in tables) to the sandbox database
#   scripts/paypal-sandbox/sandbox.sh seed [n]  create n local test accounts (default 4) and print their passwords once
#   scripts/paypal-sandbox/sandbox.sh plans     create the sandbox product and plans; prints PAYPAL_SUBSCRIPTION_PLANS
#   scripts/paypal-sandbox/sandbox.sh webhook <https://tunnel/api/webhooks/paypal>   register it; prints PAYPAL_WEBHOOK_ID
#   scripts/paypal-sandbox/sandbox.sh api       run the API (foreground)
#   scripts/paypal-sandbox/sandbox.sh web       run the web app (foreground), proxying /api to the API
#   scripts/paypal-sandbox/sandbox.sh credentials   enter the sandbox app's Client ID and Secret at hidden prompts (run it in your own terminal)
#   scripts/paypal-sandbox/sandbox.sh stripe-test-key   enter a Stripe test-mode key at a hidden prompt (PayPal checkout checks Stripe trial history)
#   scripts/paypal-sandbox/sandbox.sh resend-key   enter a Resend key at a hidden prompt so sign-in codes reach real inboxes
#   scripts/paypal-sandbox/sandbox.sh decline-next-capture   have PayPal's sandbox decline the next credits order (negative testing; decline-off disarms)
#   scripts/paypal-sandbox/sandbox.sh gateway   run the webhook-only gateway on 127.0.0.1:3002 (the only thing the tunnel may point at)
#   scripts/paypal-sandbox/sandbox.sh check     verify the configuration is isolated, without printing secrets
#   scripts/paypal-sandbox/sandbox.sh teardown  stop and delete the database cluster (sandbox.env is kept)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOME_DIR="${PAYPAL_SANDBOX_HOME:-$HOME/.vibhavgpt-paypal-sandbox}"
ENV_FILE="$HOME_DIR/sandbox.env"
PGDATA_DIR="$HOME_DIR/pg"
PORT=54329
DB=vibhavgpt_paypal_sandbox

need() { command -v "$1" >/dev/null || { echo "Missing $1. $2" >&2; exit 1; }; }
guard() { (cd "$ROOT" && node --input-type=module -e "
  import { assertIsolated, readSandboxEnv } from './scripts/paypal-sandbox/guard.mjs';
  try { assertIsolated(readSandboxEnv(), { needPayPal: process.argv[1] === 'paypal' }); }
  catch (error) { console.error(error.message); process.exit(1); }
  console.log('Sandbox configuration is isolated: PayPal sandbox, local database, no hosted services.');" "${1:-local}"); }
with_env() {
  # Apply sandbox.env to one command, never via "source": the file is parsed as data by dotenv (JSON values keep their quotes, a secret
  # containing $ or ` is never run), overrides the caller's environment, and points dotenv at it so the repository's .env is never loaded.
  node "$ROOT/scripts/paypal-sandbox/run-with-env.mjs" "$@"
}

case "${1:-}" in
  init)
    need initdb "Install PostgreSQL (brew install postgresql@16)."
    mkdir -p "$HOME_DIR"; chmod 700 "$HOME_DIR"
    if [ ! -f "$ENV_FILE" ]; then
      secret="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))')"
      cat > "$ENV_FILE" <<EOF
# VibhavGPT PayPal sandbox (local only). Never commit this file; never put live or production values here.
NODE_ENV=development
PORT=3001
DATABASE_URL=postgresql://$(whoami)@127.0.0.1:$PORT/$DB
BETTER_AUTH_SECRET=$secret
BETTER_AUTH_URL=http://localhost:5173
CLIENT_ORIGINS=http://localhost:5173
# Cloudflare's published always-pass Turnstile test keys (developers.cloudflare.com/turnstile/troubleshooting/testing/).
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA
# From developer.paypal.com > Apps & Credentials > Sandbox > your sandbox REST app.
PAYPAL_ENVIRONMENT=sandbox
PAYPAL_CLIENT_ID=
PAYPAL_CLIENT_SECRET=
# Printed by "sandbox.sh webhook" and "sandbox.sh plans".
PAYPAL_WEBHOOK_ID=
PAYPAL_SUBSCRIPTION_PLANS=
# Turn on once the four PayPal lines above are filled.
PAYPAL_CHECKOUT_ENABLED=false
# Optional: a Stripe TEST-mode key (sk_test_...) so the cross-provider checks and Stripe side of checkout can run. Leave empty otherwise.
STRIPE_SECRET_KEY=
EOF
      chmod 600 "$ENV_FILE"
      echo "Wrote $ENV_FILE (mode 600). Fill in the PayPal sandbox app's client id and secret."
    fi
    if [ ! -d "$PGDATA_DIR" ]; then
      initdb -D "$PGDATA_DIR" -U "$(whoami)" --auth=trust --no-instructions >/dev/null
      printf "listen_addresses = '127.0.0.1'\nport = %s\nunix_socket_directories = '%s'\n" "$PORT" "$HOME_DIR" >> "$PGDATA_DIR/postgresql.conf"
      echo "Created a database cluster in $PGDATA_DIR (localhost only, port $PORT)."
    fi
    "$0" db-start
    createdb -h 127.0.0.1 -p "$PORT" "$DB" 2>/dev/null && echo "Created database $DB." || echo "Database $DB already exists."
    ;;
  db-start) pg_ctl -D "$PGDATA_DIR" -l "$HOME_DIR/postgres.log" -w status >/dev/null 2>&1 || pg_ctl -D "$PGDATA_DIR" -l "$HOME_DIR/postgres.log" -w start >/dev/null; echo "Database running on 127.0.0.1:$PORT." ;;
  db-stop) pg_ctl -D "$PGDATA_DIR" -w stop >/dev/null && echo "Database stopped." ;;
  check) guard "${2:-local}" ;;
  credentials)
    [ -t 0 ] || { echo "Run this in your own terminal: it reads the secret at a hidden prompt." >&2; exit 1; }
    [ -f "$ENV_FILE" ] || { echo "Run 'sandbox.sh init' first." >&2; exit 1; }
    echo "Paste the values from developer.paypal.com > Apps & Credentials > Sandbox > your app. Nothing you type is shown or logged."
    IFS= read -r -s -p "Sandbox Client ID: " PP_ID; echo
    IFS= read -r -s -p "Sandbox Secret: " PP_SECRET; echo
    [ -n "$PP_ID" ] && [ -n "$PP_SECRET" ] || { echo "Both values are needed; nothing was changed." >&2; exit 1; }
    (cd "$ROOT" && PP_ID="$PP_ID" PP_SECRET="$PP_SECRET" ENV_FILE="$ENV_FILE" node scripts/paypal-sandbox/save-credentials.mjs)
    unset PP_ID PP_SECRET
    ;;
  stripe-test-key)
    [ -t 0 ] || { echo "Run this in your own terminal: it reads the key at a hidden prompt." >&2; exit 1; }
    [ -f "$ENV_FILE" ] || { echo "Run 'sandbox.sh init' first." >&2; exit 1; }
    echo "Paste a Stripe TEST-mode secret key (dashboard.stripe.com, Test mode on, Developers > API keys). Nothing you type is shown or logged."
    IFS= read -r -s -p "Stripe test secret key: " STRIPE_TEST_KEY; echo
    (cd "$ROOT" && STRIPE_TEST_KEY="$STRIPE_TEST_KEY" ENV_FILE="$ENV_FILE" node scripts/paypal-sandbox/save-stripe-test-key.mjs)
    unset STRIPE_TEST_KEY
    ;;
  resend-key)
    [ -t 0 ] || { echo "Run this in your own terminal: it reads the key at a hidden prompt." >&2; exit 1; }
    [ -f "$ENV_FILE" ] || { echo "Run 'sandbox.sh init' first." >&2; exit 1; }
    echo "Paste a Resend API key (resend.com > API Keys; Sending access, domain vibhavgpt.com). Nothing you type is shown or logged."
    IFS= read -r -s -p "Resend API key: " RESEND_KEY; echo
    (cd "$ROOT" && RESEND_KEY="$RESEND_KEY" ENV_FILE="$ENV_FILE" node scripts/paypal-sandbox/save-resend-key.mjs)
    unset RESEND_KEY
    ;;
  decline-next-capture) guard paypal; umask 077; rm -f "$HOME_DIR/mock-next-capture"; echo INSTRUMENT_DECLINED > "$HOME_DIR/mock-next-capture"; echo "Armed: PayPal's sandbox will decline every capture of the next credits order (for 30 minutes, or until decline-off)." ;;
  decline-off) rm -f "$HOME_DIR/mock-next-capture"; echo "Disarmed." ;;
  gateway) cd "$ROOT" && node scripts/paypal-sandbox/webhook-gateway.mjs ;;
  migrate) guard; cd "$ROOT" && with_env node scripts/migrate-database.js && with_env node scripts/migrate-auth.js ;;
  seed) guard; cd "$ROOT" && with_env node scripts/paypal-sandbox/seed-buyers.mjs "${2:-4}" ;;
  plans) guard paypal; cd "$ROOT" && node scripts/paypal-sandbox/setup-plans.mjs "${@:2}" ;;
  webhook) guard paypal; cd "$ROOT" && PAYPAL_WEBHOOK_URL="${2:?Give the tunnel URL ending in /api/webhooks/paypal}" node scripts/paypal-sandbox/register-webhook.mjs ;;
  api) guard paypal; cd "$ROOT" && with_env node --import ./scripts/paypal-sandbox/simulated-stripe.mjs --import ./scripts/paypal-sandbox/paypal-negative-testing.mjs src/server.js ;;
  web) guard; cd "$ROOT/frontend" && with_env npx vite --port 5173 --strictPort ;;
  teardown) pg_ctl -D "$PGDATA_DIR" -w stop >/dev/null 2>&1 || true; rm -rf "$PGDATA_DIR"; echo "Deleted the sandbox database cluster. $ENV_FILE was kept." ;;
  *) sed -n '2,19p' "$0"; exit 1 ;;
esac
