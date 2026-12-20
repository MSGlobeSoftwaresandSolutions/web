# Hosting Tijori Jewellery ERP as a Web App

Tijori now runs as a multi-tenant web application so users can access it directly in any browser on desktop, tablet, or phone — without installing from the Microsoft Store.

The desktop Electron app remains unchanged and continues to run locally with no sign-in required (`TIJORI_MODE=desktop`).

## Architecture

- **Frontend:** React + Vite SPA served directly by Fastify from `dist/` (with `manifest.webmanifest` so browsers can install it as a web app / home screen icon).
- **Backend:** Bundled Fastify API (`web-build/server.cjs`) running on Node.js 24+.
- **Authentication & Workspaces:** Built-in email/password sign-in (`scrypt` salted password hashes, SHA-256 hashed HttpOnly session cookies) stored in `<TIJORI_DATA_DIR>/auth.db`.
- **Per-Shop Data Isolation:** Each registered shop/business gets its own separate SQLite database file under `<TIJORI_DATA_DIR>/workspaces/<workspaceId>.db`. Shop A cannot access Shop B's inventory, bills, customers, suppliers, workshop jobs, or savings schemes.
- **Team Roles:** Each workspace supports `owner`, `admin`, and `staff` accounts. Owners and admins can add/disable team members, reset passwords, rename the shop, and download consistent `.db` backups from the **Workspace** button in the sidebar.

## 1. Run Locally (Production Web Mode)

Requires Node.js 24+.

```bash
npm install
npx prisma generate
npm run build:web
npm start
```

Open `http://localhost:4000` in your browser.
On the first visit, Tijori opens the **Create shop** setup screen so you can create your first shop workspace and owner account.

## 2. Host with Docker Compose (VPS / Self-Hosted)

```bash
docker compose up -d --build
```

Data is persisted in the named Docker volume `tijori_data` mounted at `/data`.
To configure optional settings, create a `.env` file alongside `docker-compose.yml`:

```env
PORT=4000
GOLDAPI_KEY=your-goldapi-key
TIJORI_ALLOW_REGISTRATION=true
TRUST_PROXY=true
```

### Enable HTTPS with Caddy (recommended on a VPS)

Install Caddy on your server and add a `Caddyfile`:

```caddyfile
erp.yourdomain.com {
    reverse_proxy 127.0.0.1:4000
}
```

Caddy automatically obtains and renews TLS certificates, and Tijori automatically sets the `Secure` flag on session cookies when requests arrive over HTTPS (`X-Forwarded-Proto: https`).

## 3. Host on Render

1. Push this repository to GitHub/GitLab.
2. Create a **Blueprint** in Render pointing to `render.yaml` (it configures Docker build, `/health` check, and a 5 GB persistent disk mounted at `/data`).
3. Optionally set `GOLDAPI_KEY` in the Render dashboard environment variables.

## 4. Host on Railway

1. Create a new Railway service from your repository (Railway automatically detects `Dockerfile`).
2. Add a **Volume** mounted at `/data`.
3. Set environment variables:
   - `TIJORI_DATA_DIR=/data`
   - `TRUST_PROXY=true`
   - `GOLDAPI_KEY=<optional>`
4. Set the healthcheck path to `/health`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Network interface to bind to. |
| `PORT` | `4000` | HTTP port to listen on. |
| `TIJORI_DATA_DIR` | `./data` | Persistent directory for `auth.db` and `workspaces/*.db`. |
| `TIJORI_ALLOW_REGISTRATION` | `true` | Set to `false` to disable new shop signups after the first workspace is created. |
| `TIJORI_COOKIE_SECURE` | auto | Force `Secure` cookies (`true`/`false`), or leave unset to auto-detect from HTTPS / `X-Forwarded-Proto`. |
| `TRUST_PROXY` | `false` (`true` in production) | Trust reverse proxy headers (`X-Forwarded-Proto`, `X-Forwarded-For`). |
| `CORS_ORIGIN` | disabled (same-origin) | Optional comma-separated list of allowed origins if frontend is hosted separately. |
| `GOLDAPI_KEY` | unset | Optional GoldAPI.io API key for live bullion spot rates. |
| `TIJORI_MODE` | `web` | Set to `desktop` only by the Electron shell to keep local no-login mode. |

## Backups

- **Per shop (from the UI):** Owners and admins can open **Workspace → Shop & Security → Download SQLite backup (.db)**.
- **Full server backup:** Back up the entire `<TIJORI_DATA_DIR>` directory (containing `auth.db` and `workspaces/`).

## Microsoft Store / Desktop App Live Sync

The Windows desktop app (Microsoft Store / MSIX / NSIS) works offline-first with its local SQLite database and can now stay **synced live in both directions** with your hosted Tijori web server — **no Firebase account or external database needed**.

1. Host the Tijori web server (locally, Docker/VPS, Render, or Railway).
2. In the desktop app sidebar, click **Cloud Sync**.
3. Enter your web server URL (e.g., `https://erp.yourdomain.com`) and sign in with your shop account (or create a new shop workspace right from the dialog).
4. Once connected:
   - Any sale, product, customer, supplier, stock transfer, workshop order, or savings scheme change made in the **desktop app** is automatically pushed to the web server and pushed live to open browser tabs via Server-Sent Events (SSE).
   - Any change made in the **web browser** is automatically pulled live into the desktop app within ~1 second.
   - If the internet drops, the desktop app keeps working offline and merges all changes automatically when connectivity returns.
   - Row-level merge sync keeps both sides consistent using `updatedAt` timestamps on mutable records and `id`-based unions on ledgers/transactions.
