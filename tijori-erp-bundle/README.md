# Tijori Jewellery ERP

Tijori Jewellery ERP is a web and Windows desktop application for jewellery inventory,
billing, purchasing, supplier and customer records, stock transfers, and reports.

## Host as a web application

Users can access Tijori directly in a browser without installing from the Microsoft Store.
Web mode includes built-in email/password authentication, team roles (`owner`, `admin`, `staff`),
isolated multi-tenant SQLite databases per shop workspace, and downloadable `.db` backups.

```powershell
npm run build:web
npm start
```

See [HOSTING.md](HOSTING.md) for Docker Compose, VPS/HTTPS (Caddy), Render, Railway, and environment variables.

## Workshop and customer savings

- **Orders & Repairs:** Receive customer jobs, set promised delivery dates and
  estimates, assign a karigar, track progress through delivery, filter overdue
  jobs, and review the job's change history.
- **Karigars:** Maintain an active/inactive workshop directory, record issued and
  returned metal, wastage, and accrued wages. Metal balances stay separate by
  metal and purity. All issued metal must be reconciled before a job is ready,
  delivered, or cancelled; assignment stays locked once metal has been issued.
- **Savings Schemes:** Open fixed monthly plans, collect individually numbered
  installments with unique receipts, track overdue contributions and maturity,
  and transfer completed plans plus their configured bonus into the customer
  ledger. The credit settles existing customer dues; the remainder is an
  advance. Each plan can be transferred once, after all installments are paid
  and its maturity date has arrived.
- **Stock Ageing:** Filter stock by movement, category, branch, or low quantity;
  inspect age buckets and dead stock value; export the visible results to CSV.
  Age uses the latest inward stock movement or product creation date. Valuation
  uses recorded cost with selling price as the fallback. Reports include only
  products with positive stock and sales on paid invoices.

Workshop weight entries are a custody register. Record inventory adjustments
and sales through the existing inventory and billing modules. Job estimates
and accrued wages do not record customer collections or wage payments.
Scheme collections are held in the scheme register until maturity transfer;
transferring a scheme records a customer ledger credit, not a cash payout.

These records persist in SQLite. The additive migration under
`prisma/migrations/20261014120000_workshop_savings_schemes/` is included in new
desktop databases, and the local API applies the same upgrade on startup for
existing databases. Calendar dates and maturity use Asia/Kolkata, including
month-end clamping for plans starting on the 29th, 30th, or 31st.

Run the isolated operations regression checks with:

```powershell
npm run test:operations
```

The tests create temporary SQLite databases and leave application data alone.

## How the desktop app works

- The desktop shell is built with Electron and displays the packaged local UI.
- The app starts its bundled API on a loopback address (`127.0.0.1`) for local
  communication between the UI and the service. It does not open a public
  listening service.
- The SQLite database is stored in the current Windows user's application data
  directory. The installer does not remove this database during an install or
  upgrade; keep a separate backup before making system changes.
- Live bullion rates use GoldAPI.io when configured with a `GOLDAPI_KEY`.
  Other core inventory and billing data is handled by the local app and database.

## Build the Windows installer

Install Node.js and the project dependencies, then run:

```powershell
npm install
npm run dist:windows       # Builds the NSIS installer (.exe)
npm run dist:windows:msix  # Builds the Windows MSIX installer (.msix)
```

### Local data storage

Tijori does not require an account or Google sign-in. Each Windows user has a separate local SQLite database in that user's application data folder. A new installation starts with an empty database; installing an update preserves that user's existing database. Keep a separate copy of important data using your preferred local backup method.

The x64 NSIS installer is written to `release-installer/`. It installs per user
and supports choosing an installation directory. To sign it, configure a
trusted Windows code-signing certificate using environment variables:

```powershell
$env:WIN_CSC_LINK = "C:\path\to\publisher-certificate.pfx"
$env:WIN_CSC_KEY_PASSWORD = "<certificate password>"
npm run dist:windows
Remove-Item Env:WIN_CSC_LINK, Env:WIN_CSC_KEY_PASSWORD
```

Keep the certificate and password out of the repository and use protected CI
secrets for automated builds. The certificate must identify the verified
publisher. Sign every release with the same publisher identity and verify the
installer signature before distribution (for example, with PowerShell's
`Get-AuthenticodeSignature`). Signing establishes publisher identity and
protects the files from tampering, but SmartScreen can still warn on new builds
until Microsoft has enough reputation data. A Defender malware detection is a
separate issue; signing alone does not clear a detected threat. Publishing
through the Microsoft Store is another distribution option.

## Run the development version

```powershell
npm run dev
```

For the isolated Python development launcher and its separate test database,
see `main.py`.
