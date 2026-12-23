#!/usr/bin/env bash
set -euo pipefail

host="${DEPLOY_HOST:?set DEPLOY_HOST, e.g. DEPLOY_HOST=root@sfu.example.com}"
app_dir="${DEPLOY_DIR:-/opt/nops-media-server}"
service="${DEPLOY_SERVICE:-nops-media-server}"
client_base="${DEPLOY_CLIENT_BASE:-/test/}"

cd "$(dirname "$0")/.."
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT

echo "==> checks"
npm run -s typecheck
npm run -s format:check

echo "==> build"
rm -rf dist
npm run -s build
npx vite build dev/test-client --base "$client_base" --outDir "$build_dir/test-client" --emptyOutDir --logLevel warn
cp -r dist package.json package-lock.json "$build_dir/"

echo "==> upload to $host:$app_dir"
tar cz -C "$build_dir" dist test-client package.json package-lock.json |
  ssh "$host" "set -e; rm -rf '$app_dir/.incoming'; mkdir -p '$app_dir/.incoming'; tar xz -C '$app_dir/.incoming'"

echo "==> install and restart"
ssh "$host" "set -e
cd '$app_dir'
cp .incoming/package.json .incoming/package-lock.json .
npm ci --omit=dev --no-audit --no-fund --loglevel=error
rm -rf dist test-client
mv .incoming/dist .incoming/test-client .
rm -rf .incoming
chown -R root:root dist test-client node_modules package.json package-lock.json
systemctl restart '$service'
sleep 3
systemctl is-active --quiet '$service' || { journalctl -u '$service' -n 30 --no-pager; exit 1; }
port=\$(grep -E '^INTERNAL_PORT=' .env | cut -d= -f2)
curl -fsS \"http://127.0.0.1:\${port:-4480}/health\" >/dev/null
echo 'healthy'
journalctl -u '$service' -n 3 --no-pager -o cat"

echo "==> done"
