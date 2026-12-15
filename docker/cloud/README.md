# Ostrae v2 on Taskclan Cloud

The root `Dockerfile` builds Ostrae v2 as one image for Taskclan Cloud,
which runs one container per app. `start.sh` runs the four processes inside
it and stops the container if any of them exits:

| Process  | Port | Notes |
|----------|------|-------|
| nginx    | 8080 | The frontend, and the only public port. |
| backend  | 6060 | |
| exporter | 6061 | Headless Chromium for PNG, PDF and video exports. |
| mcp      | 4401, 4402 | The MCP server and the plugin websocket. |

The container's disk does not survive a restart, so the database, Redis and
uploaded files must live outside it.

## Settings

| Variable | |
|----------|--|
| `PENPOT_PUBLIC_URI` | Required. The app's public URL. |
| `PENPOT_SECRET_KEY` | Required. A long random string; keep it stable. |
| `DATABASE_URL` | From `tsk db:create --provider neon`. Split into `PENPOT_DATABASE_*` at start; set those instead to override. |
| `REDIS_URL` | From `tsk db:create --engine redis`. Used as `PENPOT_REDIS_URI` unless that is set. |
| `PENPOT_FLAGS` | The backend's flags. The engine connection (Nitrate) is on by default; `disable-admin-console` runs without it. For Sign in with Taskclan: `enable-login-with-oidc enable-oidc-registration` (the second lets new Taskclan users in while `disable-registration` keeps email sign-up closed). |
| `PENPOT_FRONTEND_FLAGS` | The browser's flags; defaults to `PENPOT_FLAGS`. |
| `PENPOT_OBJECTS_STORAGE_BACKEND` | `s3` in production (`fs` keeps files on the container's disk, which a restart wipes). |
| `PENPOT_OBJECTS_STORAGE_S3_ENDPOINT`, `_S3_BUCKET`, `_S3_REGION` | An R2 bucket: endpoint `https://<account>.r2.cloudflarestorage.com`, region `auto`. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The R2 bucket's S3 API token. |
| `PENPOT_ADMIN_CONSOLE_URI`, `PENPOT_ADMIN_CONSOLE_SHARED_KEY` | The engine's Nitrate API, `<engine>/api/ostrae-v2/nitrate/`, and its shared key (= the engine's `OSTRAE_V2_ADMIN_CONSOLE_SHARED_KEY`). |
| `PENPOT_OIDC_BASE_URI`, `PENPOT_OIDC_CLIENT_ID`, `PENPOT_OIDC_CLIENT_SECRET`, `PENPOT_OIDC_NAME` | Sign in with Taskclan. The base URI is the engine's issuer **with a trailing slash**, `<engine>/api/ostrae-v2/oidc/`: without it the discovery URL loses `oidc` and the provider is not configured. Name it `Taskclan`. |
| `OSTRAE_LANDING_HOST` | Optional host for the landing page (`landing/`), e.g. `ostrae.ai` with the app at `app.ostrae.ai`. Other paths on it redirect to `PENPOT_PUBLIC_URI`. Requests to `*.taskclan.app` redirect there too when the public host is a custom domain. |
| `PENPOT_VIDEO_ML_RUNPOD_*` | Optional GPU cut-outs; see `experiments/video/gpu-worker/README.md`. |

The `/admin-console` location in Penpot's nginx config is removed at start:
only the backend talks to the engine.

The health check is `/readyz`, which nginx passes to the backend.
