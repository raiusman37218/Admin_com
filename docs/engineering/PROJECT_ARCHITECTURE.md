# CommerceOS — Project Architecture

**Audit Date:** 2026-11-21  
**Repository Root:** `d:\admin_com`  
**Git Branch:** `feat/saas-platform-option-b` *(Warning: large uncommitted working-tree diff replacing legacy single-store Next.js app with the monorepo — see Git & Change Management below)*  
**Scope Policy:** Standalone multi-tenant, multi-store, multi-currency CommerceOS ERP. **Shopify, WooCommerce, and external commerce-platform sync adapters are strictly OUT OF SCOPE** (preserved read-only where existing dependencies exist; excluded from active roadmap). Courier integrations (including PostEx and Manual) remain IN SCOPE.

---

## 1. Executive System Overview

CommerceOS is implemented as an **npm workspaces monorepo** following a **Balanced Modular Monolith + Dedicated Background Worker** architecture:

| Workspace | Package Name | Runtime / Stack | Files | Lines | Responsibility |
|---|---|---|---:|---:|---|
| `packages/shared` | `@commerce-os/shared` | TypeScript 5.8, Zod 3.24 | 11 | 981 | Granular RBAC matrix (35 permissions, 5 system roles), minor-unit currency math, RFC 4180 CSV parser/sanitizer, 14-state order lifecycle state machine, courier & commerce adapter contracts, realtime event & queue name constants |
| `apps/api` | `@commerce-os/api` | NestJS 11, Fastify 5, Drizzle ORM 0.40, `postgres` 3.4, `ioredis` 5.6, BullMQ 5.41, AWS S3 SDK (Cloudflare R2), Zod, Pino | 69 | 23,532 | 15 HTTP controllers (154 endpoints), PostgreSQL RLS tenant transactions, cookie session & Bearer API key auth, CSRF guard, AES-256-GCM envelope encryption, R2 media uploads, SSE realtime stream, BullMQ job producers |
| `apps/worker` | `@commerce-os/worker` | Node.js / TypeScript 5.8, BullMQ 5.41, `postgres` 3.4, `ioredis` 5.6, Nodemailer 9, Pino | 6 | 453 | Dedicated background processor for 5 BullMQ queues + 2 cron job schedulers (`courier-sync`, `maintenance`) and Redis Pub/Sub realtime notifications |
| `apps/web` | `@commerce-os/web` | Next.js 15.5 (declared `^15.1.3`, installed `15.5.20`), React 19, Lucide icons | 61 | 62,998 | Admin-only ERP web application (17 workspace routes, Next.js `/api/v1/[...path]` reverse proxy, `/invite/[token]` onboarding, SSE client, modular workspaces + monolithic `AdminDashboard.js`) |
| **Total** | | | **147** | **87,964** | *(136 source/SQL/CSS files totaling 87,755 lines)* |

---

## 2. High-Level Topology & Request Flow

```mermaid
flowchart LR
  Browser["Browser (Admin ERP UI)"] -->|"HTTP/SSE (cookies + X-Workspace-Id / X-Store-Id)"| Web["apps/web (Next.js 15.5 :3000)"]
  Web -->|"app/api/v1/[...path]/route.js reverse proxy"| Api["apps/api (NestJS 11 + Fastify 5 :4000)"]
  ApiKeyClient["Headless / API Key Client"] -->|"Authorization: Bearer cos_..."| Api
  Webhooks["Courier Webhooks (PostEx)"] -->|"POST /api/v1/webhooks/courier/..."| Api

  Api -->|"withTenant() SET LOCAL app.workspace_id (RLS)"| PG["PostgreSQL 17/18 (59 tables, 1 view)"]
  Api -->|"Rate Limit, SSE Pub/Sub, BullMQ"| Redis["Valkey 8 / Redis (or In-Memory Fallback)"]
  Api -->|"Direct Multipart / Presigned PUT"| R2["Cloudflare R2 (S3-Compatible)"]

  Redis -->|"BullMQ Queues (5)"| Worker["apps/worker (BullMQ Workers)"]
  Worker -->|"SQL (app.platform_bypass=true)"| PG
  Worker -->|"Redis PUBLISH tenant:{ws}:events"| Redis
  Worker -->|"HTTPS API"| PostEx["PostEx Courier API"]
  Worker -->|"HTTPS POST"| OutboundHooks["Tenant Plugin Webhooks"]
  Worker -->|"SMTP"| Mail["Transactional SMTP"]
```

### Request Pipeline in `apps/api`
1. **Fastify Transport (`apps/api/src/main.ts`):** `FastifyAdapter` with `trustProxy`, 10 MiB JSON body limit, `rawBody: true` (for HMAC verification), `@fastify/helmet` (`contentSecurityPolicy: false`, `crossOriginResourcePolicy: cross-origin`), `@fastify/cookie`, `@fastify/cors` (`credentials: true`), `@fastify/multipart` (max 8 files, `MAX_UPLOAD_MB` default 12 MB).
2. **Global Guard 1 — `CsrfGuard` (`apps/api/src/common/guards/csrf.guard.ts`):** Checks `Sec-Fetch-Site` and `Origin` on non-GET/HEAD/OPTIONS cookie requests (bypasses `/api/v1/webhooks/*` and `Authorization: Bearer *`). *Has known bypasses documented in `TECHNICAL_DEBT.md`.*
3. **Global Guard 2 — `AuthTenantGuard` (`apps/api/src/common/guards/auth-tenant.guard.ts`):**
   - Skips `@PublicRoute()` endpoints.
   - Authenticates either `Authorization: Bearer cos_...` (SHA-256 lookup in `api_keys`) or `commerce_os_session` HTTP-only cookie (SHA-256 lookup in `sessions` joined with `users`).
   - Resolves `workspaceId` (from `X-Workspace-Id` header or `session.activeWorkspaceId`) and `storeId` (from `X-Store-Id` header, `"all"` -> `null`, or `session.activeStoreId`).
   - Computes `allowedStoreIds` from `store_members` and applies store-level `roleOverrideId` when `activeStore` is resolved.
   - Evaluates `@RequirePermissions(...)` against `hasPermission(...)` from `@commerce-os/shared`.
   - Attaches `TenantContext` onto `request.tenantContext` (accessed via `@CurrentTenant()`).
4. **Domain Controller & Database Layer (`apps/api/src/db/index.ts`):**
   - Tenant-scoped operations wrap queries in `dbService.withTenant(workspaceId, fn, storeId?)`, which opens a PostgreSQL transaction and runs `SELECT set_config('app.workspace_id', $1, true), set_config('app.store_id', $2, true)` (`SET LOCAL`).
   - Platform/auth operations wrap queries in `dbService.withPlatformScope(fn)`, which opens a transaction with `set_config('app.platform_bypass', 'true', true)`.
5. **Global Exception Filter (`apps/api/src/common/filters/http-exception.filter.ts`):** Formats `ZodError` -> `400 VALIDATION_ERROR`, `HttpException` -> normalized JSON `{ error: { code, message, details? }, statusCode, timestamp, path }`, and unknown errors -> `500` (sanitized in production). *Note: never logs unhandled 500 stack traces.*

---

## 3. Workspace Dependency Graph

```
packages/shared  (@commerce-os/shared)
   ├── consumed by apps/api    (@commerce-os/api)
   ├── consumed by apps/worker (@commerce-os/worker)
   └── consumed by apps/web    (@commerce-os/web)  [listed in package.json, minimal direct imports]
```

### Root Scripts (`package.json`)
- `dev:api`, `dev:worker`, `dev:web`: Local hot-reload dev servers (`tsx watch`, `next dev -p 3000`).
- `build`: Sequential build `shared -> api -> worker -> web`.
- `db:generate`: `drizzle-kit generate` *(WARNING: `_journal.json` only tracks `0000_fixed_sauron.sql`; running `db:generate` today will conflict with hand-authored `0001`–`0005`)*.
- `db:migrate`: Custom runner `apps/api/src/db/run-migrations.ts` applying sorted `apps/api/drizzle/*.sql` tracked in `_commerce_os_migrations`.
- `db:seed`: `apps/api/src/db/seed.ts` (creates demo workspace, super-admin user, 2 stores, sample catalog/orders).
- `db:migrate-legacy`: `apps/api/src/db/migrate-from-supabase.ts` (incomplete one-time import script).
- `test`: Runs `node --test dist/**/*.test.js` in `packages/shared` and `apps/api` (no tests in `worker` or `web`).

---

## 4. Database Architecture (`apps/api/src/db/` & `apps/api/drizzle/`)

- **Schema Modules (6 files, 59 application tables, 153 foreign keys, 101 indexes):**
  - `identity.ts` (11 tables): `users`, `sessions`, `workspaces`, `roles`, `workspace_members`, `stores`, `store_members`, `subscriptions`, `api_keys`, `workspace_invitations`, `notifications`
  - `catalog.ts` (3 tables): `categories`, `products`, `product_variants`
  - `orders.ts` (14 tables): `customers`, `customer_addresses`, `orders`, `order_items`, `order_fulfillments`, `order_fulfillment_items`, `order_returns`, `order_return_items`, `refunds`, `customer_communications`, `customer_segments`, `cod_verifications`, `shipment_events`, `saved_views`
  - `inventory.ts` (11 tables): `inventory_locations`, `inventory_levels`, `inventory_movements`, `vendors`, `raw_materials`, `production_batches`, `production_batch_items`, `stock_transfers`, `stock_transfer_items`, `purchase_orders`, `purchase_order_items`
  - `finance.ts` (11 tables): `finance_accounts`, `supplier_bills`, `finance_transactions`, `marketing_campaigns`, `finance_settings`, `courier_settlements`, `settlement_batches`, `settlement_batch_items`, `payments`, `tax_rates`, `fx_rates`
  - `integrations.ts` (9 tables): `store_integrations`, `external_entity_mappings`, `courier_accounts`, `installed_plugins`, `webhook_deliveries`, `pixel_events`, `newsletter_subscribers`, `audit_logs`, `messaging_accounts`
- **Database Objects:**
  - **1 View:** `supplier_bill_balances` (`WITH (security_invoker = true)`).
  - **4 Functions:** `app_current_workspace_id()`, `app_is_platform_bypass()`, `prevent_audit_log_mutation()`, `touch_updated_at()`.
  - **39 Triggers:** 1 append-only trigger on `audit_logs` + 38 `updated_at` triggers across all tables with `updated_at`.
  - **Row-Level Security:** Enabled + `FORCE ROW LEVEL SECURITY` + `tenant_isolation_policy` on **56/56** `workspace_id`-bearing tables. Missing on `workspaces`, `users`, `sessions`. **Critical live-environment finding:** the configured Neon DB role (`neondb_owner`) has `rolbypassrls = true`, which bypasses even `FORCE ROW LEVEL SECURITY`.
- **Migration History:**
  - `0000_fixed_sauron.sql` — Baseline 41 tables, constraints, indexes (Drizzle-generated; non-idempotent).
  - `0001_rls_triggers_views.sql` — RLS helper functions, 38 RLS policies, partial unique indexes, `supplier_bill_balances` view, `audit_logs` immutability trigger, 30 `updated_at` triggers.
  - `0002_phase0_stabilization.sql` — Inventory `incoming`/`damaged`, order `version`/optimistic locking, `idempotency_key`, `cod_confirmation_status`, cancellation/archive timestamps, `order_items` qty split columns, `order_returns.restocked_at`.
  - `0003_phase1_foundation.sql` — 6 tables (`workspace_invitations`, `saved_views`, `stock_transfers`, `stock_transfer_items`, `purchase_orders`, `purchase_order_items`), product bundles & variant dimensions, RLS + triggers.
  - `0004_phase2_crm_cod_returns_shipping.sql` — 8 tables (`customer_communications`, `customer_segments`, `cod_verifications`, `order_return_items`, `refunds`, `order_fulfillment_items`, `shipment_events`, `messaging_accounts`), customer CRM fields, multi-RMA support, RLS + triggers.
  - `0005_phase3_finance_notifications_analytics.sql` — 4 tables (`payments`, `tax_rates`, `fx_rates`, `notifications`), user 2FA columns (`two_factor_enabled`, `totp_secret_encrypted`), RLS + triggers.

---

## 5. Backend Modules & Adapter Architecture (`apps/api/src/modules/`)

15 controllers registered in `AppModule`:
- **Identity & Tenancy:** `AuthController` (7), `WorkspacesController` (23), `HealthController` (2)
- **Catalog & Inventory:** `CatalogController` (14), `InventoryController` (17)
- **Orders, CRM, COD & Returns:** `OrdersController` (22), `CrmAndOpsController` (22)
- **Shipping & Couriers:** `CouriersController` (12) + `CourierAdapterRegistry` (`PostExCourierAdapter`, `ManualCourierAdapter`)
- **Finance & Analytics:** `FinanceController` (6) + `FinanceReportService`, `AnalyticsController` (1), `Phase3AnalyticsAndFinanceController` (15)
- **Extensibility, Media & Realtime:** `IntegrationsController` (6) + `CommerceAdapterRegistry` (`Native`, `Shopify`, `WooCommerce`, `CustomHeadless`), `PluginsAndEventsController` (4), `UploadsController` (2), `RealtimeController` (1)

### External Commerce Adapter Footprint (OUT OF SCOPE — Preservation Notes)
Existing files in `apps/api/src/modules/integrations/`:
- `adapters/shopify.adapter.ts` (436 lines), `adapters/woocommerce.adapter.ts` (289 lines), `adapters/custom-headless.adapter.ts` (88 lines), `adapters/native.adapter.ts` (65 lines), `commerce-adapter.registry.ts`, `integrations.controller.ts`, `adapters.test.ts`.
- Dependent tables: `store_integrations`, `external_entity_mappings`, `stores.platform_type`.
- Dependent UI: `IntegrationsWorkspace.js` (also hosts API Keys management!), store creation modal platform selector.
- **Architectural Directive:** Do **not** build out Shopify/WooCommerce sync, webhooks, or import/export. Retain schema tables and `native`/`custom_headless` + API Key flows intact; decouple API Key management from external channel sync UI when refactoring.

---

## 6. Background Worker & Realtime Architecture (`apps/worker` & `RealtimeController`)

- **5 BullMQ Queues (`QUEUE_NAMES`):**
  1. `courier-sync` — Cron `*/15 * * * *` (`COURIER_SYNC_CRON`) + on-demand `POST /api/v1/couriers/sync`. Polls PostEx tracking API, updates `orders` (does **not** write `shipment_events` or `order_fulfillments`), publishes `courier.synced` SSE event.
  2. `outbound-webhooks` — Triggered on order creation & plugin test. Delivers signed JSON POST to enabled `installed_plugins.webhook_url` and logs to `webhook_deliveries`.
  3. `notifications` — Single hardcoded "Order Confirmed" SMTP email template via Nodemailer. Incompatible with `team-invitation-email` jobs enqueued by `WorkspacesController`.
  4. `maintenance` — Cron `0 3 * * *`. Prunes `pixel_events` older than `PIXEL_RETENTION_DAYS` (default 90) and expired/revoked `sessions`.
  5. `commerce-sync` — Stub handler (updates `store_integrations.last_synced_at` only; out of scope for Shopify/WooCommerce).
- **Realtime SSE (`GET /api/v1/stream`):**
  - Uses Redis Pub/Sub channel `tenant:{workspaceId}:events` when Redis is online, falling back to an in-process `EventEmitter` when Redis is offline.
  - Emits `connected`, heartbeats every 25s, and domain events.
  - Frontend `TenantProvider` subscribes only to 5 events (`order.created`, `order.updated`, `inventory.updated`, `courier.synced`, `integration.synced`), omitting `notification.created`, `order.deleted`, and `catalog.updated`.

---

## 7. Frontend Architecture (`apps/web/`)

- **App Router Pattern:** 17 workspace routes (`/`, `/orders`, `/orders/cod`, `/orders/returns`, `/products`, `/categories`, `/inventory`, `/customers`, `/shipping`, `/courier-ops`, `/couriers`, `/finances`, `/analytics`, `/events`, `/plugins`, `/calculator`, `/settings`) all mount `<AdminClientWrapper initialSection="..." />` which dynamically loads `AdminDashboard.js` (`ssr: false`). Sidebar clicks use `window.history.pushState` + local React state to avoid remounting.
- **API Proxy:** `apps/web/app/api/v1/[...path]/route.js` (98 lines) forwards `/api/v1/*` to `API_INTERNAL_URL` (default `http://127.0.0.1:4000`), preserving `Set-Cookie` headers and streaming response bodies.
- **Invitation Page:** `apps/web/app/invite/[token]/page.js` (99 lines) verifies and accepts team invitations.
- **Workspace Decomposition Status (Completed in Phase 3):**
  - **Modularized Workspaces & Shared Modules:** `DashboardWorkspace`, `AnalyticsSuiteWorkspace`, `CustomersCrmWorkspace`, `FinanceWorkspace` (+ `FinanceOverview`), `MultiWarehouseWorkspace`, `InventoryWorkspace`, `VariantInventoryDrawer`, `CodConfirmationWorkspace`, `ReturnsRmaWorkspace`, `OrdersWorkspace` (+ `orderPrintTemplates.js`), `ProductsWorkspace` (+ `ProductEditorModal`), `CategoriesWorkspace` (+ `CategoryEditModal`), `ShippingHubWorkspace`, `CourierWorkspace` (`CourierOperationsPanel`, `CouriersPanel`), `EventsWorkspace`, `PluginsWorkspace`, `IntegrationsWorkspace`, `SettingsWorkspace` (+ `BackendHealthPanel`), `ArticlePriceCalculator`, `CommandPalette`, `NotificationsAndSecurityDrawer`, and `AdminSharedUi`.
  - **Compact App Shell (`AdminDashboard.js`, 1,926 lines):** Manages topbar/sidebar navigation, `@commerce-os/shared` `hasPermission()` RBAC gating, workspace/store context switching, debounced SSE refresh, and top-level catalog/order state coordination.
  - **Active Topbar Drawer:** `NotificationsAndSecurityDrawer.js` is mounted directly inside `.adminTopActions` and subscribed to live `notification.created` SSE events; orphaned `WorkspaceBar.js` has been retired.
- **CSS Architecture:** `apps/web/app/admin.css` (with the orphaned 46px `.adminSidebar` top-offset removed) + `apps/web/app/finance-overview.css` (loaded once via `app/layout.js`).

---

## 8. Environment, Deployment & Git State

- **Containerization:** `docker-compose.yml` defines 5 services (`postgres:17-alpine`, `valkey:8-alpine`, `api`, `worker`, `web`) with multi-stage Node 22 Alpine Dockerfiles. No `.dockerignore` exists at repo root.
- **Local Environment Observation (2026-11-21):**
  - Node `v24.18.0`, npm `11.16.0`; Docker, `psql`, and `redis-cli` are not installed on PATH.
  - `.env` defines only 7 keys (`NODE_ENV`, `API_PORT`, `APP_BASE_URL`, `API_INTERNAL_URL`, `CORS_ALLOWED_ORIGINS`, `DATABASE_URL`, `DATABASE_ADMIN_URL` pointing to Neon PostgreSQL 18.7). `REDIS_URL`, `AUTH_SECRET`, `ENCRYPTION_MASTER_KEY`, `R2_*`, and `SMTP_*` are unset (API falls back to dev defaults and in-memory Redis fallback).
  - Legacy `.env.local` from the deleted Supabase storefront still exists at repo root and is loaded by `apps/api/src/config/env.ts`.
- **Git Working Tree Warning:** Branch `feat/saas-platform-option-b` contains the entire monorepo (`apps/`, `packages/`, `docker-compose*.yml`, `tsconfig.base.json`, `.env.example`) as **untracked files** alongside hundreds of unstaged deletions of the old storefront. Before Phase 1 changes, the user should review and create a clean baseline checkpoint commit.
