#!/usr/bin/env bash
# Build Spire Autopsy and deploy it to the tronbyt-host Pi.
#
# The site is fully static (vite base './', hash routing), so Caddy's
# file_server serves it directly — no runtime, no container, no backend.
# Caddy owns two entry points, matching the box's existing convention:
#   http://spire.local, http://spire.lan   host-based (mDNS + UniFi DNS)
#   http://tronbyt-host.local:8792         port, for the dashboard's dot
#
# Re-run this any time to push a new build; rsync --delete keeps the
# deployed tree exactly equal to dist/.
#
#   scripts/deploy-pi.sh
set -euo pipefail

HOST="${SPIRE_PI_HOST:-tronbyt}"          # ~/.ssh/config alias
REMOTE_ROOT="${SPIRE_PI_ROOT:-/srv/spire-autopsy}"
STAGE="/tmp/spire-autopsy-deploy"

cd "$(dirname "$0")/.."

echo "==> Building"
npm run build

echo "==> Staging to ${HOST}:${STAGE}"
# Two hops: rsync as the login user into /tmp (no sudo over rsync), then
# sudo-move into /srv, which is root-owned and caddy-readable.
ssh "$HOST" "rm -rf '$STAGE' && mkdir -p '$STAGE'"
rsync -a --delete dist/ "$HOST:$STAGE/"

echo "==> Installing to ${REMOTE_ROOT}"
ssh "$HOST" "sudo mkdir -p '$REMOTE_ROOT' \
  && sudo rsync -a --delete '$STAGE'/ '$REMOTE_ROOT'/ \
  && sudo chown -R root:caddy '$REMOTE_ROOT' \
  && sudo find '$REMOTE_ROOT' -type d -exec chmod 750 {} + \
  && sudo find '$REMOTE_ROOT' -type f -exec chmod 640 {} + \
  && rm -rf '$STAGE'"

echo "==> Reloading Caddy"
ssh "$HOST" "sudo systemctl reload caddy"

echo "==> Deployed. http://spire.local/  ·  http://spire.lan/"
ssh "$HOST" "curl -sS -o /dev/null -w 'spire.local  -> HTTP %{http_code}\n' -H 'Host: spire.local' http://127.0.0.1/ ; \
             curl -sS -o /dev/null -w 'port 8792    -> HTTP %{http_code}\n' http://127.0.0.1:8792/"
