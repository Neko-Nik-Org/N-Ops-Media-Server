#!/usr/bin/env bash
set -euo pipefail

host="${DEPLOY_HOST:?set DEPLOY_HOST, e.g. DEPLOY_HOST=root@sfu.example.com}"
app_dir="${DEPLOY_DIR:-/opt/nops}"
read -r -a extra <<<"${DEPLOY_EXTRA:-}"

cd "$(dirname "$0")/.."
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
tag="$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . || echo -dirty)"

echo "==> checks"
npm run -s typecheck
npm run -s format:check

echo "==> build test page"
npx vite build dev/test-client --base / --outDir "$build_dir/web" --emptyOutDir --logLevel warn

echo "==> upload $tag to $host:$app_dir"
tar cz Dockerfile .dockerignore docker-compose.yaml package.json package-lock.json tsconfig.json src "${extra[@]}" \
  -C "$build_dir" web |
  ssh "$host" "set -e; rm -rf '$app_dir/.incoming'; mkdir -p '$app_dir/.incoming'; tar xz -C '$app_dir/.incoming'"

echo "==> build images and restart"
ssh "$host" "set -e
cd '$app_dir'
rm -rf app web
mv .incoming/web web
mv .incoming app
cp app/docker-compose.yaml compose.yaml
if [ -d app/deploy ]; then cp app/deploy/compose*.yaml .; fi
export TAG='$tag'
docker compose build --quiet
docker compose up -d --remove-orphans
for i in \$(seq 1 30); do
  state=\$(docker inspect -f '{{.State.Health.Status}}' \$(docker compose ps -q sfu))
  [ \"\$state\" = healthy ] && break
  sleep 2
done
[ \"\$state\" = healthy ] || { docker compose logs --tail 40 sfu; exit 1; }
docker compose ps --format '{{.Service}}: {{.Status}} ({{.Image}})'
docker image prune -f --filter 'until=168h' >/dev/null"

echo "==> done ($tag)"
