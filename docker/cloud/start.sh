#!/usr/bin/env bash
# Runs Ostrae v2's four processes in one container (see the root Dockerfile):
#
#   nginx     :8080  the frontend, and the only public port
#   backend   :6060
#   exporter  :6061
#   mcp       :4401 (HTTP) and :4402 (plugin websocket)
#
# They talk over localhost. If any of them exits, the container exits, so the
# platform restarts the whole thing rather than running half an app.
set -euo pipefail

: "${PENPOT_PUBLIC_URI:?PENPOT_PUBLIC_URI is required}"

# `tsk db:create` hands the app DATABASE_URL (postgresql://user:pass@host/db)
# and REDIS_URL. The backend wants a JDBC-style URI with the credentials
# apart, so split them unless PENPOT_DATABASE_URI is set explicitly.
if [[ -z "${PENPOT_DATABASE_URI:-}" && -n "${DATABASE_URL:-}" ]]; then
  eval "$(python3 - <<'PY'
import os, shlex
from urllib.parse import urlsplit, unquote
u = urlsplit(os.environ["DATABASE_URL"])
host = u.hostname + (f":{u.port}" if u.port else "")
query = u.query or "sslmode=require"
print("export PENPOT_DATABASE_URI=" + shlex.quote(f"postgresql://{host}{u.path}?{query}"))
print("export PENPOT_DATABASE_USERNAME=" + shlex.quote(unquote(u.username or "")))
print("export PENPOT_DATABASE_PASSWORD=" + shlex.quote(unquote(u.password or "")))
PY
)"
fi
if [[ -z "${PENPOT_REDIS_URI:-}" && -n "${REDIS_URL:-}" ]]; then
  export PENPOT_REDIS_URI="$REDIS_URL"
fi

export PENPOT_BACKEND_URI=http://127.0.0.1:6060
export PENPOT_EXPORTER_URI=http://127.0.0.1:6061
export PENPOT_MCP_URI=http://127.0.0.1:4401
export PENPOT_MCP_URI_WS=http://127.0.0.1:4402
export PENPOT_INTERNAL_URI=http://127.0.0.1:8080
export PENPOT_DISABLE_IPV6_LISTEN=${PENPOT_DISABLE_IPV6_LISTEN:-true}

# The exporter and MCP read the same Redis as the backend.
export PENPOT_MCP_REDIS_URI=${PENPOT_MCP_REDIS_URI:-${PENPOT_REDIS_URI:-}}
export PENPOT_MCP_BACKEND_URI=${PENPOT_MCP_BACKEND_URI:-$PENPOT_BACKEND_URI/}
export PENPOT_MCP_SERVER_HOST=127.0.0.1

# The backend and the browser get different flags: the backend needs
# admin-console (the engine's Nitrate API), the browser must not reach it
# through nginx. PENPOT_FRONTEND_FLAGS defaults to the backend's flags.
BACKEND_FLAGS=${PENPOT_FLAGS:-}
FRONTEND_FLAGS=${PENPOT_FRONTEND_FLAGS:-$BACKEND_FLAGS}

# Other Taskclan Cloud hostnames for this app (the default <app>.taskclan.app)
# redirect to PENPOT_PUBLIC_URI. The frontend calls the API at the public
# URI, so a page loaded from another host would make cross-origin calls the
# browser blocks. /readyz stays on any host for the platform's health check.
public_host=$(python3 -c 'import os; from urllib.parse import urlsplit; print(urlsplit(os.environ["PENPOT_PUBLIC_URI"]).hostname or "")')
public_origin=${PENPOT_PUBLIC_URI%/}
if [[ -n "$public_host" && "$public_host" != *.taskclan.app ]]; then
  cat > /etc/nginx/overrides/server.d/canonical-host.conf <<NGINX
set \$ostrae_redirect "";
if (\$host ~* "\\.taskclan\\.app\$") { set \$ostrae_redirect "1"; }
if (\$uri = /readyz) { set \$ostrae_redirect ""; }
if (\$ostrae_redirect) { return 301 ${public_origin}\$request_uri; }
NGINX
else
  rm -f /etc/nginx/overrides/server.d/canonical-host.conf
fi

# The landing page (landing/ in the repo) on its own host, e.g. ostrae.ai
# while the app is at app.ostrae.ai. On that host only the page and its
# files are served; any other path (an old app link, the API) redirects to
# the same path on PENPOT_PUBLIC_URI. Unset: no landing page.
if [[ -n "${OSTRAE_LANDING_HOST:-}" ]]; then
  cat > /etc/nginx/overrides/server.d/landing-host.conf <<NGINX
set \$ostrae_landing "";
if (\$host = "${OSTRAE_LANDING_HOST}") { set \$ostrae_landing "1"; }
if (\$uri = /readyz) { set \$ostrae_landing ""; }
set \$ostrae_landing_req "\$ostrae_landing:\$uri:\$args";
if (\$ostrae_landing_req ~ "^1:/(index\\.html)?:\$") { rewrite ^ /__landing/index.html last; }
if (\$ostrae_landing_req ~ "^1:/(styles\\.css|assets/[A-Za-z0-9._-]+):") { rewrite ^/(.*)\$ /__landing/\$1 last; }
if (\$ostrae_landing = "1") { return 301 ${public_origin}\$request_uri; }

location ^~ /__landing/ {
    internal;
    alias /opt/penpot/landing/;
    include /etc/nginx/nginx-security-headers.conf;
}
NGINX
else
  rm -f /etc/nginx/overrides/server.d/landing-host.conf
fi

# Stored files. Taskclan Cloud runs on Cloudflare, which refuses requests
# from inside its network to R2's S3 API endpoint (error 1000), so nginx
# cannot stream them: the browser follows the backend's redirect and fetches
# them from R2 itself. That needs the R2 bucket's CORS policy to allow GET
# from PENPOT_PUBLIC_URI, and the endpoint's origin in the CSP.
if [[ "${PENPOT_OBJECTS_STORAGE_BACKEND:-}" == "s3" ]]; then
  export PENPOT_ASSETS_REDIRECT_MODE=${PENPOT_ASSETS_REDIRECT_MODE:-client}
fi
if [[ "${PENPOT_ASSETS_REDIRECT_MODE:-}" == "client" && -n "${PENPOT_OBJECTS_STORAGE_S3_ENDPOINT:-}" ]]; then
  storage_origin=$(python3 -c 'import os; from urllib.parse import urlsplit; u = urlsplit(os.environ["PENPOT_OBJECTS_STORAGE_S3_ENDPOINT"]); print(f"{u.scheme}://{u.netloc}" if u.scheme and u.netloc else "")')
  if [[ -n "$storage_origin" ]]; then
    export PENPOT_CSP_IMG_SRC_EXTRA="${PENPOT_CSP_IMG_SRC_EXTRA:+$PENPOT_CSP_IMG_SRC_EXTRA }$storage_origin"
    export PENPOT_CSP_CONNECT_SRC_EXTRA="${PENPOT_CSP_CONNECT_SRC_EXTRA:+$PENPOT_CSP_CONNECT_SRC_EXTRA }$storage_origin"
    export PENPOT_CSP_FONT_SRC_EXTRA="${PENPOT_CSP_FONT_SRC_EXTRA:+$PENPOT_CSP_FONT_SRC_EXTRA }$storage_origin"
  fi
fi

pids=()

(cd /opt/penpot/backend && exec ./run.sh) &
pids+=($!)

(cd /opt/penpot/exporter && exec node app.js) &
pids+=($!)

(cd /opt/penpot/mcp && exec node index.js --multi-user) &
pids+=($!)

# Penpot's nginx entrypoint renders the config from the templates, then runs
# its arguments. The admin-console location would proxy the engine's Nitrate
# API to the internet; the engine is called by the backend only.
(
  export PENPOT_FLAGS="$FRONTEND_FLAGS"
  exec bash /opt/penpot/nginx-entrypoint.sh bash -c \
    'rm -f /etc/nginx/overrides/server.d/admin-console-locations.conf; exec nginx -g "daemon off;"'
) &
pids+=($!)

trap 'kill -TERM "${pids[@]}" 2>/dev/null || true' TERM INT

# Wait for the first process to stop, then take the rest down with it.
set +e
wait -n "${pids[@]}"
status=$?
echo "ostrae: a process exited (status $status); stopping the container" >&2
kill -TERM "${pids[@]}" 2>/dev/null
wait
exit "$status"
