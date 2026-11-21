# CommerceOS — Master Execution Backlog (Phases 1–7)

**Audit Date:** 2026-11-21  
**Scope Enforcement:** **Shopify integration, WooCommerce integration, and external commerce-platform sync/import/export are permanently REMOVED from this backlog.** All tasks focus exclusively on making native, standalone CommerceOS (including PostEx and Manual courier operations) secure, reliable, tested, and production-ready.

---

## Pre-Phase 1 Gate: Git Baseline Checkpoint
- ~~**[GIT-01]**~~ **[DONE — commit `759f498`]** Established baseline checkpoint commit on `feat/saas-platform-option-b` (with `.env` and `.env.local` verified gitignored).

---

## PHASE 1 — Project Stabilization *(COMPLETED)*
*Goal: Reliable local/staging startup, clean database tooling, working Redis/R2/worker connectivity, and verified environment configuration.*

| ID | Priority | Status | Task | Target Files |
|---|---|---|---|---|
| **P1-01** | P0 | **DONE** | **Fix Worker `.env` loading, Neon/TLS DB connection (`normalizePgUrl`), and transaction-scoped RLS bypass** | `packages/shared/src/pg-connection.ts`, `apps/worker/src/main.ts`, `apps/worker/src/processors/worker-handlers.ts` |
| **P1-02** | P0 | **DONE** | **Remove runtime auto-DDL from `DatabaseService.onModuleInit()`, harden `run-migrations.ts` (advisory lock + atomic tx + checksums), fix `pg-url.ts` `prepare` flag** | `apps/api/src/db/index.ts`, `apps/api/src/db/run-migrations.ts`, `apps/api/src/db/pg-url.ts` |
| **P1-03** | P0 | **DONE** | **Wire Pino structured logging & unhandled exception logging** | `apps/api/src/common/filters/http-exception.filter.ts` |
| **P1-04** | P1 | **DONE** | **Fix Redis & BullMQ reconnection strategy, atomic Lua rate limit, memory cap & SSE Pub/Sub refcounting** | `apps/api/src/common/redis.service.ts`, `apps/api/src/common/queues.service.ts` |
| **P1-05** | P1 | **DONE** | **Fix `R2StorageService` HTTP exceptions + strict AVIF check + real live `HealthController` RLS/secret diagnostics** | `apps/api/src/common/r2-storage.service.ts`, `apps/api/src/modules/uploads/uploads.controller.ts`, `apps/api/src/modules/health/health.controller.ts` |
| **P1-06** | P1 | **DONE** | **Fix Next.js API Proxy (`HEAD`, SSE `request.signal` abort, `X-Accel-Buffering`) & add `extractApiError()`** | `apps/web/app/api/v1/[...path]/route.js`, `apps/web/lib/apiClient.js` |
| **P1-07** | P2 | **DONE** | **Harden `seed.ts` (prod guard, no plaintext password log, owner role lookup, canonical statuses) & update `.env.example`** | `apps/api/src/db/seed.ts`, `.env.example` |

---

## PHASE 2 — Security & Authentication *(COMPLETED — Code + Migration `0006`)*
*Goal: Eliminate all P0/P1 security vulnerabilities, enforce mandatory 2FA at login, enforce real PostgreSQL FORCE RLS, and close every tenant/store/RBAC gap.*

| ID | Priority | Status | Task | Target Files |
|---|---|---|---|---|
| **P2-01** | **P0** | **DONE** | **Fix Team Invitation Account Takeover (`SEC-01`)** — Existing users must authenticate (active matching session or current password + 2FA) before joining; validate `storeIds`, `maxMembers`, and owner-only owner invites | `auth.controller.ts`, `workspaces.controller.ts`, `app/invite/[token]/page.js` |
| **P2-02** | **P0** | **DONE** | **Complete & Enforce TOTP 2FA Login Challenge (`SEC-02`) + Password Reset + Session Management** — `POST /auth/login` never sets cookie before `POST /auth/2fa/verify`; TOTP replay step guard + 8 one-time hashed recovery codes; password+code required to disable 2FA; session-only `/security/*`; `POST /auth/forgot-password` & `/reset-password`; `GET/DELETE /auth/sessions`; UI in `AdminLogin.js` & `NotificationsAndSecurityDrawer.js` | `totp.ts`, `auth.controller.ts`, `phase3-analytics.controller.ts`, `AdminLogin.js`, `NotificationsAndSecurityDrawer.js`, `0006_phase2_security_hardening.sql` |
| **P2-03** | **P0** | **DONE (Ops Pending: `commerce_app` DB role)** | **Complete FORCE RLS Coverage (`SEC-03`, `SEC-13`)** — 60/60 application tables now have `ENABLE` + `FORCE ROW LEVEL SECURITY` + isolation policies (`workspaces`, `users`, `sessions`, `auth_challenges` added in `0006`). *Ops action:* Switch runtime `DATABASE_URL` from `neondb_owner` (`BYPASSRLS`) to a dedicated `NOBYPASSRLS` `commerce_app` role. | `0006_phase2_security_hardening.sql`, `apps/api/src/db/index.ts`, `.env.example` |
| **P2-04** | **P0** | **DONE** | **Fix Cross-Tenant User/Session Mutation in `WorkspacesController` (`SEC-04`)** — Removed admin overwrite of global `users.passwordHash`/`name`; scoped session revocations to `activeWorkspaceId = tenant.workspaceId`; prevented removing/disabling last active owner | `workspaces.controller.ts` |
| **P2-05** | **P1** | **DONE** | **Close Store Isolation & RBAC Permission Leaks (`SEC-05`, `SEC-06`, `SEC-07`, `SEC-11`)** — Enforced store scope on `settings`, `subscribers`, `inventory/transfers`, `finance`, `analytics`, `completeness`, `notifications`, `events`, `integrations`, `stream` SSE; permission-gated `/search` & `/analytics/reports`; blocked API key scope escalation & invalid-store widening; enforced `roleOverrideId` intersection in `X-Store-Id: all`; validated `storeId` in `switch-context` | `workspaces.controller.ts`, `orders.controller.ts`, `inventory.controller.ts`, `finance.controller.ts`, `analytics.controller.ts`, `phase3-analytics.controller.ts`, `integrations.controller.ts`, `plugins-events.controller.ts`, `realtime.controller.ts`, `auth-tenant.guard.ts`, `auth.controller.ts` |
| **P2-06** | **P1** | **DONE** | **Harden CSRF, SSRF, Rate Limiting, Crypto & Sessions (`SEC-08`, `SEC-09`, `SEC-10`, `SEC-12`, `SEC-14`, `SEC-15`)** — Fail-closed `CsrfGuard` + no non-`cos_` Bearer-to-cookie fallback; DNS-resolving SSRF guard + IPv4-mapped IPv6/CGNAT/Docker host blocking; removed blind `CF-Connecting-IP` trust; per-email login & invite/2FA/password rate limits; async `scrypt` & strict 16-byte GCM auth tag; fixed logout `clearCookie` domain; sibling session revocation on password change | `csrf.guard.ts`, `auth-tenant.guard.ts`, `crypto.service.ts`, `auth.controller.ts`, `phase3-analytics.controller.ts`, `plugins-events.controller.ts` |
| **P2-07** | **P0** | **DONE** | **Fix `audit_logs` Immutability Trigger vs FK Cascade Deadlock (`DB-01`)** — Dropped cascading FKs on immutable `audit_logs` ledger in `0006` | `0006_phase2_security_hardening.sql` |

---

## PHASE 3 — Frontend Architecture & Shell Repair *(COMPLETED)*
*Goal: Restore unreachable security/notification UX, fix RBAC lockout and error rendering bugs, and incrementally decompose `AdminDashboard.js` while preserving visual identity.*

| ID | Priority | Status | Task | Target Files |
|---|---|---|---|---|
| **P3-01** | **P0** | **DONE** | **Fix Frontend RBAC Permission Lockout (`FE-01`)** — Unified permission checks via `@commerce-os/shared` `hasPermission()` with canonical colon scopes (`"orders:read"`, `"orders:export"`, `"couriers:read"`, etc.) across sidebar, workspace routes, `MobileBottomNav`, and `CommandPalette` | `apps/web/components/AdminDashboard.js`, `apps/web/components/shell/CommandPalette.js` |
| **P3-02** | **P0** | **DONE** | **Mount `NotificationsAndSecurityDrawer` in Active Shell & Retire Orphaned `WorkspaceBar.js` (`FE-02`)** — Mounted `<NotificationsAndSecurityDrawer />` into `.adminTopActions`, connected live `notification.created` SSE listener, removed orphaned `WorkspaceBar.js`, and removed the 46px `.adminSidebar` top-offset CSS override | `apps/web/components/AdminDashboard.js`, `apps/web/components/shell/NotificationsAndSecurityDrawer.js`, `apps/web/app/admin.css` |
| **P3-03** | **P1** | **DONE** | **Fix `"[object Object]"` Error Handling & Auth/Tenant Switch UX (`FE-05`, `FE-07`)** — Wired `extractApiError()`, eliminated duplicate `/api/v1/auth/me` mount fetch in `AdminDashboard.js`, added `res.ok` + header rollback + `switchError` banner to `switchWorkspace`/`switchStore`, added `subscribeRealtime` event registry + sequence counter for all 10 `RealtimeEventType` events, fixed `FinancePanel` `initialTab` forwarding, preserved fractional digits in `formatCurrency.js`, and gated `/calculator` by `manufacturingEnabled` | `apps/web/lib/tenantContext.js`, `apps/web/lib/formatCurrency.js`, `apps/web/components/AdminDashboard.js`, `apps/web/components/FinanceWorkspace.js`, `apps/web/components/IntegrationsWorkspace.js` |
| **P3-04** | **P1** | **DONE** | **Remove Dead Legacy Code (~1,330 Lines) & Extract `CategoriesWorkspace` & Shared Primitives** — Removed dead `DashboardHome`, `ExecutiveAnalyticsSuite`, `CustomersPanel`/`CustomerProfileDrawer`, `demoOrders`, duplicate `AdminLoadingShell`, and unused constants; extracted `AdminSharedUi.js` and `CategoriesWorkspace.js` | `apps/web/components/shared/AdminSharedUi.js`, `apps/web/components/catalog/CategoriesWorkspace.js`, `apps/web/components/AdminDashboard.js` |
| **P3-05** | **P1** | **DONE** | **Extract `ProductsWorkspace` & Shared `VariantInventoryDrawer`** — Extracted `ProductsWorkspace` + `ProductEditorModal` and `VariantInventoryDrawer.js`; cleaned Cloudinary-only URL restriction while preserving visual layout | `apps/web/components/catalog/ProductsWorkspace.js`, `apps/web/components/inventory/VariantInventoryDrawer.js`, `apps/web/components/AdminDashboard.js` |
| **P3-06** | **P1** | **DONE** | **Extract `OrdersWorkspace` & Print Templates** — Extracted `orderPrintTemplates.js` and `OrdersWorkspace.js` (`OrdersWorkspace`, `OrderDetailDrawer`, `DraftOrderDialog`, `OrderTable`, order domain helpers) | `apps/web/lib/orderPrintTemplates.js`, `apps/web/components/orders/OrdersWorkspace.js`, `apps/web/components/AdminDashboard.js` |
| **P3-07** | **P2** | **DONE** | **Extract `InventoryWorkspace` & `CourierWorkspace` + Deduplicate CSS Import** — Extracted `InventoryWorkspace.js` and `CourierWorkspace.js`, reducing `AdminDashboard.js` from 15,958 lines to 1,926 lines; deduplicated `finance-overview.css` import in `FinanceWorkspace.js` | `apps/web/components/inventory/InventoryWorkspace.js`, `apps/web/components/shipping/CourierWorkspace.js`, `apps/web/components/FinanceWorkspace.js`, `apps/web/components/AdminDashboard.js` |

---

## PHASE 4 — Core CommerceOS Business Modules *(COMPLETED)*
*Goal: Fix all data-integrity, concurrency, accounting, and workflow bugs across all 10 native ERP modules.*

| ID | Priority | Status | Module | Task | Acceptance Criteria |
|---|---|---|---|---|---|
| **P4-01** | **P0** | **DONE** | **Orders & Couriers** | **Fix Booking/Fulfillment Inventory Corruption (`BIZ-01`)** | Added `fulfillOrderStockInTx` in `CouriersController` (`bookOrderShipment`, `resolveShipmentException` `mark_delivered`, `postCourierOperations`, `receiveCourierWebhook`) so `on_hand` is decremented and `reserved` is released atomically with `inventory_movements` whenever `qty_fulfilled` is incremented; updated `releaseOrderReservations` to restore unreturned fulfilled stock if an undelivered booked order is cancelled. |
| **P4-02** | **P0** | **DONE** | **Returns & Refunds** | **Unify Return Statuses, Cap Refunds & Validate Exchange Stock (`BIZ-02`, `BIZ-05`)** | Unified `RETURN_TRANSITIONS`, `isRefundCompletedStatus`, and `isReturnRestockedStatus` across `OrdersController`, `CrmAndOpsController`, and `AnalyticsController`; added `FOR UPDATE` order lock and cumulative refund cap (`existingOrderRefundsMinor + amountMinor <= order.totalMinor`) in `issueReturnRefund`; added available stock check and true variant/product `unitCostMinor` resolution in `createExchangeOrder`; sorted `variantId` before `FOR UPDATE` in `inspectReturnItems`. |
| **P4-03** | **P0** | **DONE** | **Finance** | **Fix Reconciliation Double-Posting, Paired Transfers & Cumulative Payments (`BIZ-03`, `BIZ-08`)** | Enforced `finance:reconcile` and `FOR UPDATE` status guard on `POST /api/v1/finance/reconcile-batch/:batchId` and `POST /api/v1/finance/settlements/reconcile`; populated `settlement_batch_items`; made `void_batch` void the linked `finance_transactions` cashbook receipt and reset linked `courier_settlements`; made `PATCH /api/v1/finance/transactions` and `edit_transaction` synchronize paired transfer legs via `transfer_group_id`; computed cumulative captured payments + verified advance in `recordOrderPayment`. |
| **P4-04** | **P1** | **DONE** | **Couriers & Finance & Plugins** | **Move External HTTP Calls Outside PostgreSQL Transactions (`BIZ-04`)** | Refactored `CouriersController` (`bookOrderShipment`, `postCourierOperations`), `FinanceController` (`reconcileBatch` `action === "sync"`), and `PluginsAndEventsController` (`managePlugin` test webhook & `recordTestEvent` Meta CAPI) so external HTTP requests execute outside `withTenant` DB transactions. |
| **P4-05** | **P1** | **DONE** | **Orders & Inventory** | **Fix Stock Reservation, Concurrency Locking & Bulk/Import Workflows (`BIZ-07`)** | Added `reserveUnreservedOrderItems` and wired stock reservation on draft promotion in `updateOrder`, `bulkOrderAction`, `recordCodAction` (`confirm`), and `importOrdersCsv`; blocked cancelling delivered orders in `bulkOrderAction` and `recordCodAction` (`reject_cancel`); voided `customer_advance` cashbook entries on order cancellation; added `FOR UPDATE` locks on `stock_transfers` and `purchase_orders` parent rows; updated `catalog/bulk` `price_percent` to scale `product_variants.priceMinor`; recalculated `unitCostMinor` in `production_batches` `add_cost`; excluded cancelled/draft/archived orders from 30-day velocity projection. |
| **P4-06** | **P1** | **DONE** | **Analytics & Customers** | **Fix Analytics P&L Truncation & Deduplicate Customer Endpoints (`BIZ-08`, `BIZ-10`)** | Computed `allOrderProfitability` P&L totals (`totalDiscounts`, `totalCogsDelivered`, `totalCourierFees`, `totalTaxEstimated`) across all matching period orders before slicing `.slice(0, 120)` for UI display; unified `GET /api/v1/customers` and `/customers/directory` via `computeCustomerMetrics` with courier-normalized delivery/return checks and configurable VIP/High-Value thresholds. |
| **P4-07** | **P2** | **DONE** | **Database Integrity & Indexing** | **Add Missing `CHECK` Constraints, Partial Uniques & Performance Indexes (`DB-03`, `DB-04`, `DB-05`)** | Applied migration `0007_phase4_business_integrity.sql` adding non-negative stock/money `CHECK` constraints, partial unique indexes (`inventory_locations_one_default_per_store_uniq`, `courier_accounts_one_default_per_ws_uniq`), case-insensitive `users_email_lower_idx`, and 16 missing `workspace_id`/FK indexes; pushed filtering into SQL in `listOrders`, `listAuditLogs`, and `listMovements`. |
| **P4-08** | **P2** | **DONE** | **Settings & Integrations** | **Decouple API Keys from Out-of-Scope Commerce Sync UI** | Added a dedicated **API Keys** tab inside `SettingsWorkspace.js` (`/settings`) for creating, viewing, and revoking scoped `cos_live_...` API keys; enforced creator ownership or `settings:manage` permission on `DELETE /api/v1/saved-views/:id`. |

---

## PHASE 5 — Worker & Realtime System
*Goal: Reliable, idempotent background processing and end-to-end live SSE updates (excluding external commerce-platform sync).*

| ID | Priority | Task | Target Files | Acceptance Criteria |
|---|---|---|---|---|
| **P5-01** | **P0** | **Fix `notification.created` (plus `order.deleted`, `catalog.updated`) SSE Wiring** | `apps/web/lib/tenantContext.js`, `apps/web/components/shell/NotificationsAndSecurityDrawer.js`, `apps/web/components/AdminDashboard.js` | Subscribe to all canonical `RealtimeEventType` events using an event-bus/listener registry (no single-state overwrite on bursts); auto-update notification bell count & toast on `notification.created`; debounce workspace refreshes. |
| **P5-02** | **P0** | **Generate Persistent `shipment_events` & Update `order_fulfillments` on All Courier Status Changes** | `apps/worker/src/processors/worker-handlers.ts`, `apps/api/src/modules/couriers/couriers.controller.ts` | Worker `processCourierSync`, manual `couriers/operations` sync, and `POST /api/v1/webhooks/courier/:provider/:accountId` all insert deduplicated `shipment_events`, sync `order_fulfillments` + `orders` canonical status/COGS/stock, and publish `courier.synced` SSE events. |
| **P5-03** | **P1** | **Fix Notification Email Worker, Outbound Webhook Idempotency & Maintenance Cleanup** | `apps/worker/src/processors/worker-handlers.ts`, `apps/worker/src/main.ts` | Support typed notification email templates (`order-confirmed`, `team-invitation`, `password-reset`) with pooled SMTP transporter; fan out 1 BullMQ job per `(pluginKey, eventId)` for idempotent webhook retries using documented `X-CommerceOS-Secret` + HMAC signature; replace `sql.unsafe` in maintenance with parameterized interval and prune expired invitations/notifications/old webhook deliveries; add structured job telemetry and graceful shutdown verification. |

---

## PHASE 6 — Comprehensive Quality Assurance
*Goal: Build a trustworthy automated test pyramid covering real database transactions, security controls, business workflows, worker jobs, and critical UI paths.*

| ID | Priority | Test Category | Key Scenarios |
|---|---|---|---|
| **P6-01** | **P0** | **Database & Tenant/Store Isolation Integration Tests** | Live PostgreSQL test suite (under `commerce_app` `NOBYPASSRLS` role) proving Workspace A cannot read/mutate Workspace B rows via RLS, and Store-restricted users cannot access sibling store orders, finance, analytics, or SSE streams. |
| **P6-02** | **P0** | **Security & Auth Integration Tests** | Registration, login with & without 2FA (assert no session cookie before TOTP verification), TOTP replay rejection, invite acceptance (proving existing user ATO is blocked), API key scope ceiling, CSRF enforcement, SSRF DNS/IPv6 blocking, rate limiting, R2 upload size/magic-byte rejection. |
| **P6-03** | **P0** | **Inventory Concurrency & Order Lifecycle Tests** | Parallel `Promise.all` order creations racing on last unit of stock (`FOR UPDATE`), optimistic locking conflict (`409`), idempotency key deduplication, `draft -> confirmed -> booked -> delivered -> returned -> QC restock`, stock transfer & PO double-receive prevention. |
| **P6-04** | **P1** | **Finance, Refunds & Courier Reconciliation Tests** | Double-entry transfer voiding, cumulative payment status, over-refund rejection, PostEx mocked booking/tracking/webhook/`shipment_events`, settlement batch reconciliation idempotency and batch voiding, multi-currency FX math. |
| **P6-05** | **P1** | **Worker & Realtime Tests** | Unit/integration tests for `processCourierSync`, `processOutboundWebhook`, `processNotificationEmail`, `processMaintenance`, exponential backoff/retry idempotency, and multi-client SSE Pub/Sub disconnect resilience. |
| **P6-06** | **P2** | **Frontend & E2E Tests + Performance Smoke Tests** | Component/E2E tests (Playwright/React Testing Library) for login + 2FA, workspace/store switching, order creation, product CRUD, RBAC custom-role gating, notification SSE reception, plus query-plan/load checks on 10k-order pagination & analytics. |

---

## PHASE 7 — Production Readiness
*Goal: Hardened container builds, CI/CD, observability, backups/restore verification, and deployment runbooks (no automatic deployment without approval).*

| ID | Priority | Task | Acceptance Criteria |
|---|---|---|---|
| **P7-01** | **P1** | **Harden Dockerfiles, `.dockerignore` & `docker-compose.yml`** | Add `.dockerignore`, pin base image digests, switch to `npm ci` + `npm prune --omit=dev`, exclude `*.test.js`/`.map` from prod images, add `tini`, fix `web` `HOSTNAME=0.0.0.0` & `--chown=appuser`, add `HEALTHCHECK` to `web` & `worker`, enable Valkey auth, stop exposing API port `4000` publicly, set container resource limits & `no-new-privileges`. |
| **P7-02** | **P1** | **CI/CD Pipeline & Automated Migration Strategy** | GitHub Actions workflow running `build` + unit + PostgreSQL integration tests on every PR; documented zero-downtime migration & rollback procedure. |
| **P7-03** | **P1** | **Monitoring, Backups, Restore Drill & Smoke Tests** | Sentry/OpenTelemetry error tracking integration, structured JSON logs, automated encrypted PostgreSQL `pg_dump`/PITR backup schedule, tested restore procedure on staging DB, and post-deploy production smoke test checklist (R2, SMTP, HTTPS/TLS, SSE, PostEx). |
