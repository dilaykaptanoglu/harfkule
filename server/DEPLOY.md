# HarfKule API — public deploy (Render)

TestFlight cannot reach `127.0.0.1`. Host this Express + SQLite API, then bake the HTTPS URL into Expo via `EXPO_PUBLIC_API_URL`.

Free Render notes: spins down after ~15 min idle (~1 min wake); filesystem is **ephemeral** (SQLite resets on redeploy/spin-down — **all users/sessions/games wiped**). Device still holds the old token → every online action returns **`Geçersiz oturum`**. Recovery: app **Çıkış** → register again (same username is fine after wipe). Fine for TestFlight MVP. Free plan **cannot** mount `/data` — use `DATA_DIR=/tmp/harfkule`. For durable sessions, use a **paid Render disk** (`DATA_DIR=/data`) or Fly (`fly.toml` volume), then rebuild is not required for auth survival.

---

## Option A — Dashboard: New Web Service (Docker preferred)

1. Open https://dashboard.render.com and sign in.
2. **New +** → **Web Service**.
3. **Connect GitHub** (first time: authorize Render) → select **`dilaykaptanoglu/harfkule`**.
4. Settings:

| Field | Value |
| --- | --- |
| Name | `harfkule` / `harfkule-api` |
| Region | Frankfurt (or closest) |
| Branch | Matchmaking PR branch `cursor/matchmaking-lobbies-bf83` (includes live API fixes), or `main` after merge |
| Root Directory | `server` |
| Runtime | **Docker** (preferred) |
| Dockerfile Path | `./Dockerfile` (relative to Root Directory `server`) |
| Instance type | **Free** |

5. **Environment** (Add Environment Variable):

| Key | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATA_DIR` | `/tmp/harfkule` (free / ephemeral). Only use `/data` with a **paid** persistent disk. |

Do **not** set `PORT` — Render provides it.

6. Leave **Disk** empty on free (no persistent disk).
7. Click **Create Web Service** → wait until status is **Live**.
8. Copy the public URL (e.g. `https://harfkule.onrender.com`).
9. Smoke: open `https://YOUR-HOST/health` → `{"ok":true,"service":"harfkule-api",...}`  
   First request after idle may take ~30–60s (cold start).

### Fallback: Native Node (no Docker)

Use when the service is already Node (e.g. `https://harfkule.onrender.com`). `tsx` is a **production** dependency so Render’s omit-dev install still includes it.

| Field | Value |
| --- | --- |
| Runtime | **Node** |
| Root Directory | `server` |
| Branch | `cursor/matchmaking-lobbies-bf83` (or `main` after merge) |
| Build Command | `npm install` |
| Start Command | `npx tsx src/index.ts` (or `npm start`) |
| Env | `NODE_ENV=production`, `DATA_DIR=/tmp/harfkule` |

Do **not** set `PORT` or `DATA_DIR=/data` on free. After code fixes land, **Manual Deploy** → **Deploy latest commit**.

If unset, the server defaults to `./data` under the process cwd (writable on Node).

---

## Option B — Blueprint

1. **New +** → **Blueprint**
2. Repo `dilaykaptanoglu/harfkule`, branch with `render.yaml` (`DATA_DIR=/tmp/harfkule`)
3. Apply → wait for `harfkule-api` Live

---

## Option C — Agent deploy via API token (no paste in chat)

1. Render Dashboard → **Account Settings** → **API Keys** → **Create API Key**
2. Cursor Dashboard → Cloud Agents → this environment → **Secrets** → add:
   - Name: `RENDER_API_KEY`
   - Value: the key (never paste into chat)
3. Tell the agent “Render secret added” — agent can create/deploy the service and write `eas.json`.

---

## After you have the HTTPS URL

1. `eas.json` already has `EXPO_PUBLIC_API_URL=https://harfkule.onrender.com` (preview + production).
2. Rebuild + TestFlight:

```bash
git pull origin main   # or the PR branch
npm ci
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit -p ios --latest --profile production
```

---

## Local API (dev only)

```bash
cd server && npm ci && npm start   # :8787, SQLite in ./data
# Expo: EXPO_PUBLIC_API_URL=http://<LAN-IP>:8787 npx expo start
```

## Fly.io (optional paid/alternative)

See `fly.toml` in this folder if you prefer Fly over Render (`DATA_DIR=/data` + volume).
