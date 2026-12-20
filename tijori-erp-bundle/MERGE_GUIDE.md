# Tijori ERP — Clean GitHub Bundle

This folder contains the clean, source-only Tijori Jewellery ERP codebase (web app + multi-tenant auth + desktop-to-web live sync + Electron desktop app).

## What Was Excluded (for security & repo cleanliness)

- `.env` (real secrets / `GOLDAPI_KEY`) — use `.env.example` as a template instead
- `desktop/certs/` (private code-signing `.pfx` / `.cer` files)
- Local databases: `data/`, `prisma/dev.db`, `.python-test-data/`, `*.db`, `*.db-wal`, `*.db-shm`
- Build artifacts & dependencies: `node_modules/`, `dist/`, `web-build/`, `desktop-build/`, `release/`, `release-installer/`, `apps/api/dist/`, `packages/shared/dist/`, `build/installer-files.nsh`, `.github-pages-deploy/`

## Merging Into Your Existing GitHub Website Repository

### Option 1: Keep your marketing/landing website at `/` and Tijori ERP in a subfolder (Recommended)
1. Copy the contents of this folder into a subfolder in your website repo, e.g. `erp/` (or `tijori-app/`).
2. Point a subdomain like `app.yourdomain.com` (or `erp.yourdomain.com`) to the hosted Tijori service.
3. On **Railway / Render / Docker**, set the **Root Directory** to `erp` (matching your subfolder name) and deploy using the included `Dockerfile`.
4. Add a **"Launch Web App"** button on your main website linking to `https://app.yourdomain.com`.

### Option 2: Make Tijori ERP the root of the repository
1. Copy the contents of this folder into your repo root (review `README.md`, `index.html`, and `public/` before overwriting anything from your existing site).
2. Preserve your existing site's legal pages or merge them with `public/privacy-policy.html` and `public/terms-of-service.html`.

## First Run After Cloning

```bash
npm install
npx prisma generate
npm run build:web
npm start
```

Open `http://localhost:4000` to create your first shop workspace.
See `HOSTING.md` for full deployment instructions (Railway, Render, Docker Compose, VPS/Caddy HTTPS, backups, and Microsoft Store desktop live sync).
