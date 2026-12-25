# GCIMS POS & Inventory MVP

[![CI](https://github.com/xinrilie/gcims-pos/actions/workflows/ci.yml/badge.svg)](https://github.com/xinrilie/gcims-pos/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-brightgreen)](https://nodejs.org)

Prototype point of sale and inventory system for a single café outlet, offline-first:
one local SQLite file, no database server. One cashier catalog supports prepared café
products with recipes (BOM) and retail products linked to inventory SKUs.

> **Prototype only.** Cash payment confirmation is test-only (flag
> `GCIMS_ALLOW_TEST_ONLY_PAYMENT=true`, never in production). Do not deploy this
> setup for real payments or production use.

## Stack

- **Backend:** Node.js 22+, JavaScript ES modules, Fastify 5.
- **Frontend:** plain HTML, CSS, and browser JavaScript served by Fastify.
- **Database:** SQLite single file via `sql.js` (`DB_PATH`, default
  `./db/gcims_offline.db`). The `src/lib/db.js` adapter exposes the pg-style
  `{ query, exec }` client the services were written against and translates the
  PostgreSQL dialect they use (casts, `gcims.` schema prefix, `now()`, …) to SQLite.
- **Validation and security:** Zod, bcrypt password hashes, HttpOnly JWT session
  cookies with CSRF protection, DB-backed role/permission checks (company + outlet
  scope), Helmet, CORS allowlist, and rate limits.

Authentication is DB-backed: login resolves the user's company/outlet membership
(only active companies/outlets/accounts can sign in), sets a short-lived JWT in an
HttpOnly `SameSite=Strict` cookie (default 15 minutes; `Secure` in production), and
every protected route re-checks account status, membership, `auth_token_version`
(session revocation), and permissions such as `pos.order.create` or
`admin.inventory.read`. Logout and admin password/status changes revoke sessions by
bumping `auth_token_version`. Procurement and stocktake approvals use maker-checker.

The admin panel includes cashier/admin accounts, product and BOM management,
inventory filters, stock ledger, stocktake approval/posting, supplier catalog,
purchase orders, and goods receipt posting. The kitchen display is API-only.

## Features

- **Cashier POS** — catalog with stock-aware sellability, shifts with blind-close
  variance, cart with per-order discounts (percent/fixed, permission-gated),
  test-only cash payment, receipts, and audited **void bill** with stock restore.
- **Recipe-driven inventory** — versioned BOM per menu variant (prepared) and
  retail SKU stock, FEFO lot allocation, time-boxed stock reservations, and an
  append-only stock ledger as the source of truth.
- **Procurement & stocktake** — suppliers, purchase orders, goods receipts with
  partial acceptance/rejection, and maker-checker approvals throughout.
- **Admin panel** — accounts, menus & BOM management, inventory & ledger,
  sales/shift reports with CSV export, dashboard.
- **Offline-first** — one local SQLite file; Plan workbook and SakuPOS sales
  importers included.

## Screenshots

| Admin dashboard | POS kasir |
| --- | --- |
| <img src="docs/screenshots/01-admin-dashboard.png" width="420" alt="Admin dashboard"> | <img src="docs/screenshots/02-pos-checkout.png" width="420" alt="POS checkout success"> |

Demo data shown; prices in screenshots are flagged test prices.

## Quick start

Requirements: Node.js 22+ and npm. On Windows PowerShell use `npm.cmd` if the
execution policy blocks `npm.ps1`.

```powershell
npm ci
Copy-Item .env.example .env
# Edit .env: set DB_PATH and a private JWT_SECRET (at least 32 characters).
npm.cmd run db:migrate -- --dry-run
npm.cmd run db:migrate
npm.cmd run bootstrap:admin
npm.cmd run check
npm.cmd test
npm.cmd run dev
```

> **Upgrading from the old offline schema?** Earlier `gcims_offline.db` /
> `db_gcims_test.db` files were built from `0000_sqlite_offline_first.sql`, whose
> schema is incompatible with the current one. Move those files aside first;
> `db:migrate` refuses to apply the new schema on top of them.

Open `http://127.0.0.1:3000/`. Login sends Admin to `/admin` and Cashier to `/pos`.
The bootstrap creates the prototype account `admin@local.test` / `admin` unless
`ADMIN_EMAIL`/`ADMIN_NAME`/`ADMIN_PASSWORD` are all set — change it before sharing
the database file, and never use it outside local testing.

GitHub Actions runs `npm ci`, `npm run check`, and `npm test` on pushes and pull
requests targeting `main`.

## API overview

All API routes live under `/api/v1` and use cookie-based JWT auth (except
`POST /auth/login`, `POST /auth/pin`, and the payment webhook).

| Area | Routes |
| --- | --- |
| Auth | `POST /auth/login`, `POST /auth/pin`, `POST /auth/logout`, `GET /auth/me` |
| POS & catalog | `GET /outlets/:outletId/catalog`, `GET /cashier/stock`, `GET /outlets/:outletId/stock-locations` |
| Orders & payments | `POST /outlets/:outletId/orders`, `GET/PUT /orders/:orderId`, `POST /orders/:orderId/cancel`, `POST /orders/:orderId/void`, `GET /orders/:orderId/receipt`, `POST /orders/:orderId/payments`, `GET/POST /payments/:paymentId`, `POST /webhooks/payments/:providerCode` |
| Shifts & cash | `GET/POST /cashier/shifts`, `POST /cashier/shifts/:shiftId/close`, `GET /cashier/shift`, `POST /cashier/drawer-events`, `GET /cashier/transactions` |
| Kitchen display | `GET /kds/tickets`, `GET /kds/tickets/:ticketId`, `PATCH /kds/tickets/:ticketId/status`, `PATCH /kds/tickets/:ticketId/items/:ticketItemId/status` |
| Procurement | `GET /procurement/inventory-items`, `/procurement/suppliers`, `/procurement/purchase-orders`, `/procurement/goods-receipts` (CRUD, submit, approve, reject, receive, post) |
| Stocktake | `GET/POST /admin/stocktakes`, `GET /admin/stocktakes/:stocktakeId`, `PUT /admin/stocktakes/:stocktakeId/items/:itemId`, `POST /admin/stocktakes/:stocktakeId/cancel` |
| Admin | `/admin/dashboard`, `/admin/sales`, `/admin/shifts`, `/admin/expenses`, `/admin/inventory`, `/admin/inventory/ledger`, `/admin/menus`, `/admin/admins`, `/admin/cashiers` |

## Project map

| Path | Contents |
| --- | --- |
| `src/` | Fastify app, authentication, API routes, and business services |
| `public/` | POS, Admin, login pages, styles, browser JavaScript, and local assets |
| `db/sqlite_schema.sql` | Active SQLite schema (source of truth for `db:migrate`) |
| `scripts/` | SQLite migration runner, encrypted backup/restore, admin bootstrap, Plan catalog and SakuPOS sales importers |
| `tests/` | Unit, source-contract, and db-adapter integration tests |
| `docs/` | Design notes and operational procedures |

## Database changes

See [`db/README.md`](db/README.md). The migration runner applies
`db/sqlite_schema.sql` idempotently; schema edits are made there directly (single
outlet file — no numbered migration chain). `npm run db:migrate -- --dry-run` prints
the target and plan without touching the file. Backups are encrypted SQLite copies
(`npm run db:backup` / `db:restore`, needs `GCIMS_BACKUP_KEY`).

The Plan-workbook catalog (220 items, 55 menus, 401 BOM lines) is imported with
`scripts/import_plan_catalog.py` (see `db/README.md`). Variant prices are
deterministic test prices flagged `is_test_price` — set real prices in the admin
panel before operating. No opening stock is imported; enter it via stocktake /
goods receipt. The older PostgreSQL seed files under `db/seeds/` are legacy
reference only.

## Useful commands

```bash
npm run check        # JavaScript syntax checks
npm test             # unit, contract, and adapter tests
npm run dev          # local development server with watch mode
npm start            # start the server
npm run db:migrate -- --dry-run
npm run db:migrate
npm run db:backup
npm run db:restore -- ./backups/NAMA_FILE.gcims.enc
```

## Collaboration and safety

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a branch.
- `.env`, the SQLite file, backups, and `node_modules` are excluded by `.gitignore`.
  Commit `.env.example`, never `.env`. The database file contains password hashes
  and business data — treat it like a credential.
- Payments are not connected to a production provider. QRIS/card/transfer return
  `PAYMENT_PROVIDER_NOT_CONFIGURED`.

## License

MIT — see [LICENSE](./LICENSE).
