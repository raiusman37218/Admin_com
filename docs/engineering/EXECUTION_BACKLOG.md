# CommerceOS — Master Execution Backlog (Phases 1–7)

**Audit Date:** 2026-11-21  
**Scope Enforcement:** **Shopify integration, WooCommerce integration, and external commerce-platform sync/import/export are permanently REMOVED from this backlog.** All tasks focus exclusively on making native, standalone CommerceOS (including PostEx and Manual courier operations) secure, reliable, tested, and production-ready.

---

## Pre-Phase 1 Gate: Git Baseline Checkpoint
- **[GIT-01]** Inspect and checkpoint the current uncommitted working tree on `feat/saas-platform-option-b` (with user approval) before modifying any source code, and archive/remove obsolete `.env.local` legacy Supabase keys so they are not accidentally loaded by `env.ts`.

---

## PHASE 1 — Project Stabilization
*Goal: Reliable local/staging startup, clean database tooling, working Redis/R2/worker connectivity, and verified environment configuration.*

| ID | Priority | Task | Target Files | Acceptance Criteria |
|---|---|---|---|---|
| **P1-01** | P0 | **Fix Worker `.env` loading, Neon/TLS DB connection (`normalizePgConnection`), and transaction-scoped RLS bypass** | `apps/worker/src/main.ts`, `apps/worker/src/processors/worker-handlers.ts`, `packages/shared` (or shared pg helper) | Worker loads `.env`, connects cleanly to Neon/managed PG and local PG, never calls session-level `set_config(..., false)` on a connection pool, and rejects default master key in production. |
| **P1-02** | P0 | **Remove runtime auto-DDL from `DatabaseService.onModuleInit()` & harden `run-migrations.ts`** | `apps/api/src/db/index.ts`, `apps/api/src/db/run-migrations.ts`, `apps/api/src/db/pg-url.ts` | Remove `ALTER TABLE` from API boot; wrap each SQL migration + `_commerce_os_migrations` insert in a single transaction with `pg_advisory_lock`; fix `pg-url.ts` `prepare` flag (`!isPooler`); reconcile Drizzle `_journal.json` or formalize SQL migration workflow. |
| **P1-03** | P0 | **Wire real Pino structured logging & unhandled exception logging** | `apps/api/src/main.ts`, `apps/api/src/common/filters/http-exception.filter.ts` | All unhandled 500 errors log structured JSON with `requestId` and stack trace while sanitizing client responses; secret headers/fields redacted. |
| **P1-04** | P1 | **Fix Redis & BullMQ reconnection strategy + SSE Pub/Sub refcounting** | `apps/api/src/common/redis.service.ts`, `apps/api/src/common/queues.service.ts` | Bounded exponential reconnect instead of permanent disconnect after 2–3 failures; atomic Lua script for rate-limit `INCR`+`EXPIRE`; bounded `memoryRateBuckets` cap; channel subscriber refcount so 1 client disconnect never unsubscribes sibling users in the same workspace. |
| **P1-05** | P1 | **Fix `R2StorageService` error types, local dev upload behavior, and `HealthController` diagnostics** | `apps/api/src/common/r2-storage.service.ts`, `apps/api/src/modules/uploads/uploads.controller.ts`, `apps/api/src/modules/health/health.controller.ts` | Throw `BadRequestException`/`ServiceUnavailableException` instead of raw `Error`; accurately report R2 availability in `system-health`; query real `pg_class` RLS status and current role `rolbypassrls` in `securityAudit` instead of hardcoded `"ok"`. |
| **P1-06** | P1 | **Fix Next.js API Proxy (`HEAD` export, SSE `request.signal` abort, error contract)** | `apps/web/app/api/v1/[...path]/route.js`, `apps/web/lib/apiClient.js` | Export `HEAD`, pass `signal: request.signal` to upstream `fetch`, set `X-Accel-Buffering: no` for SSE responses, and add shared `extractApiError()` helper in `apiClient.js`. |
| **P1-07** | P2 | **Harden `seed.ts` & `.env.example`** | `apps/api/src/db/seed.ts`, `.env.example` | Block `seed.ts` in `NODE_ENV=production`, stop printing plaintext password, fix owner role lookup on re-runs, align seeded order statuses to canonical snake_case, and document non-superuser `commerce_app` DB role setup. |

---

## PHASE 2 — Security & Authentication
*Goal: Eliminate all P0/P1 security vulnerabilities, enforce mandatory 2FA at login, enforce real PostgreSQL FORCE RLS, and close every tenant/store/RBAC gap.*

| ID | Priority | Task | Target Files | Acceptance Criteria |
|---|---|---|---|---|
| **P2-01** | **P0** | **Fix Team Invitation Account Takeover (`SEC-01`)** | `apps/api/src/modules/auth/auth.controller.ts`, `apps/api/src/modules/workspaces/workspaces.controller.ts`, `apps/web/app/invite/[token]/page.js` | Existing users accepting an invite MUST authenticate (logged-in session matching `invite.email` or password + 2FA verification) before joining; never mint an unauthenticated session for an existing user; validate `invite.storeIds` belong to `workspaceId`; block inviting `owner` by non-owners; enforce `maxMembers` limit. |
| **P2-02** | **P0** | **Complete & Enforce TOTP 2FA Login Challenge (`SEC-02`)** | `apps/api/src/modules/auth/auth.controller.ts`, `apps/api/src/modules/analytics/phase3-analytics.controller.ts` (move security routes to `AuthController`), `apps/web/components/AdminLogin.js`, `apps/api/drizzle/0006_*.sql` | When `users.twoFactorEnabled === true`, `POST /auth/login` returns `{ requires2fa: true, challengeToken }` (short-lived single-use challenge stored hashed in Redis/DB) and **never issues a session cookie** until `POST /auth/2fa/verify` succeeds. Require session-only auth (block API keys) + password/TOTP re-auth on `2fa/setup` & `2fa/disable`; upgrade secret to 20 bytes; add TOTP replay protection and hashed recovery backup codes. |
| **P2-03** | **P0** | **Enforce Real PostgreSQL `NOBYPASSRLS` Role & Complete RLS Coverage (`SEC-03`, `SEC-13`)** | `apps/api/drizzle/0006_*.sql`, `apps/api/src/db/index.ts`, docs/ops setup | Add FORCE RLS policies to `workspaces` (`id = app_current_workspace_id()`) and defensive RLS to `users`/`sessions`; reset `app.platform_bypass = 'false'` inside `withTenant()`; validate UUID format on `workspaceId`; create and verify dedicated `commerce_app` role (`NOBYPASSRLS`, non-owner) on PostgreSQL. |
| **P2-04** | **P0** | **Fix Cross-Tenant User/Session Mutation in `WorkspacesController` (`SEC-04`)** | `apps/api/src/modules/workspaces/workspaces.controller.ts` | Stop workspace admins from overwriting global `users.passwordHash`/`name` of multi-workspace users; scope session revocation on member update/delete to sessions active in `tenant.workspaceId`; prevent deleting the last active workspace `owner`. |
| **P2-05** | **P1** | **Close All 12+ Store Isolation & RBAC Permission Leaks (`SEC-05`, `SEC-06`, `SEC-07`, `SEC-11`)** | `workspaces.controller.ts`, `orders.controller.ts`, `inventory.controller.ts`, `finance.controller.ts`, `analytics.controller.ts`, `phase3-analytics.controller.ts`, `integrations.controller.ts`, `plugins-events.controller.ts`, `realtime.controller.ts`, `auth-tenant.guard.ts`, `auth.controller.ts` | Enforce `resolveScopedStoreIds`/`assertStoreAllowed` on all store-scoped endpoints and SSE stream; gate `/api/v1/search` slices and `/api/v1/analytics/reports` financial fields by exact permissions; prevent API key scope escalation & invalid-store widening; prevent `X-Store-Id: all` from bypassing restrictive `roleOverrideId`; validate `storeId` in `switch-context`; scope `notifications` by `userId` & `storeId`. |
| **P2-06** | **P1** | **Harden CSRF, SSRF, Rate Limiting, Session Lifecycle & Uploads (`SEC-08`, `SEC-09`, `SEC-10`, `SEC-12`, `SEC-14`, `SEC-15`)** | `csrf.guard.ts`, `auth-tenant.guard.ts`, `crypto.service.ts`, `r2-storage.service.ts`, `auth.controller.ts`, `worker-handlers.ts` | Eliminate Bearer/cookie CSRF mismatch and fail-open CSRF; implement DNS-resolving SSRF guard (blocking IPv4-mapped IPv6, `[::]`, CGNAT, Docker internal hosts, redirects); stop blindly trusting `CF-Connecting-IP`; add rate limits on invites, webhooks, 2FA verify, password change, uploads; switch to async `scrypt`; add GCM `authTagLength: 16`; fix logout `clearCookie` domain; revoke sibling sessions on password change; add session listing/revocation + password-reset flow; bind `ContentLength` on presigned R2 URLs & tighten AVIF magic-byte check. |
| **P2-07** | **P0** | **Fix `audit_logs` Immutability Trigger vs FK Cascade Deadlock (`DB-01`)** | `apps/api/drizzle/0006_*.sql` | Decouple `audit_logs` from cascading `DELETE`/`UPDATE` FKs (drop `ON DELETE CASCADE`/`SET NULL` FKs on immutable audit ledger or allow controlled archival) so user/workspace lifecycle operations don't crash. |

---

## PHASE 3 — Frontend Architecture & Shell Repair
*Goal: Restore unreachable security/notification UX, fix RBAC lockout and error rendering bugs, and incrementally decompose `AdminDashboard.js` while preserving visual identity.*

| ID | Priority | Task | Target Files | Acceptance Criteria |
|---|---|---|---|---|
| **P3-01** | **P0** | **Fix Frontend RBAC Permission Lockout (`FE-01`)** | `apps/web/components/AdminDashboard.js`, `apps/web/components/shell/CommandPalette.js` | Unify frontend permission checks using `@commerce-os/shared` `hasPermission()` / normalized colon scopes across sidebar, workspace routes, `MobileBottomNav`, and `CommandPalette`. |
| **P3-02** | **P0** | **Mount `NotificationsAndSecurityDrawer` in Active Shell & Retire Orphaned `WorkspaceBar.js` (`FE-02`)** | `apps/web/components/AdminDashboard.js`, `apps/web/components/shell/NotificationsAndSecurityDrawer.js`, `apps/web/components/WorkspaceBar.js`, `apps/web/app/admin.css` | Wire Notifications bell, Guided Onboarding, 2FA Setup, and Change Password drawer into the active topbar; remove dead `WorkspaceBar.js`; remove the broken 46px `.adminSidebar` top-offset CSS rule. |
| **P3-03** | **P1** | **Fix `"[object Object]"` Error Handling & Auth/Tenant Switch UX (`FE-05`, `FE-07`)** | `apps/web/lib/apiClient.js`, `apps/web/lib/tenantContext.js`, `apps/web/components/AdminLogin.js`, `apps/web/app/invite/[token]/page.js`, workspaces | Replace `data.error \|\| ...` with shared `extractApiError(data, fallback)`; eliminate duplicate `/api/v1/auth/me` call; check `res.ok` before reload in `switchWorkspace`/`switchStore`; fix `FinancePanel` `initialTab` prop forwarding; fix `formatCurrency.js` fractional currency formatting; gate `/calculator` route by `manufacturingEnabled`. |
| **P3-04** | **P1** | **Remove Dead Legacy Code (~1,330 Lines) & Extract `CategoriesWorkspace`** | `apps/web/components/AdminDashboard.js`, `apps/web/components/catalog/CategoriesWorkspace.js` | Delete dead `DashboardHome`, `ExecutiveAnalyticsSuite`, `CustomersPanel`, `demoOrders`, duplicate `AdminLoadingShell`; extract `CategoriesPanel` + `CategoryEditModal` cleanly. |
| **P3-05** | **P1** | **Extract `ProductsWorkspace` & Shared `VariantInventoryDrawer` / `CSVImportModal`** | `apps/web/components/AdminDashboard.js`, `apps/web/components/catalog/ProductsWorkspace.js`, `apps/web/components/shared/` | Extract Product Editor Modal, `ProductsPanel`, bulk actions, and product state out of `AdminDashboard.js`; neutralize hardcoded `"Kurtis"` / `"Cloudinary"` remnants. |
| **P3-06** | **P1** | **Extract `OrdersWorkspace` & Print Templates** | `apps/web/components/AdminDashboard.js`, `apps/web/components/orders/OrdersWorkspace.js`, `apps/web/lib/orderPrintTemplates.js` | Extract `OrdersPanel`, `OrderDetailDrawer`, `DraftOrderDialog`, `OrderTable`, and the 833-line HTML print generator. |
| **P3-07** | **P2** | **Consolidate `InventoryWorkspace` & Retire Duplicated Legacy Courier Panels + CSS Cleanup** | `apps/web/components/AdminDashboard.js`, `apps/web/components/inventory/`, `apps/web/components/shipping/ShippingHubWorkspace.js`, `apps/web/app/admin.css`, `apps/web/components/FinanceWorkspace.js` | Extract `InventoryPanel` + `ProductionBatchModal`; consolidate `/courier-ops` and `/couriers` into `ShippingHubWorkspace`; deduplicate `finance-overview.css` import; prune dead storefront CSS from `admin.css`; improve table accessibility, loading/empty states, and responsive breakpoints. |

---

## PHASE 4 — Core CommerceOS Business Modules
*Goal: Fix all data-integrity, concurrency, accounting, and workflow bugs across all 10 native ERP modules.*

| ID | Priority | Module | Task | Acceptance Criteria |
|---|---|---|---|---|
| **P4-01** | **P0** | **Orders & Couriers** | **Fix Booking/Fulfillment Inventory Corruption (`BIZ-01`)** | Decouple `bookOrderShipment` from premature `qtyFulfilled` inflation (or atomically deduct `onHand` & `reserved` on dispatch/fulfillment with `inventory_movements` ledger entries) so stock levels remain 100% accurate from `draft -> confirmed -> booked -> delivered -> returned`. |
| **P4-02** | **P0** | **Returns & Refunds** | **Unify Return Statuses, Cap Refunds & Validate Exchange Stock (`BIZ-02`, `BIZ-05`)** | Standardize canonical return statuses across `OrdersController`, `CrmAndOpsController`, and `AnalyticsController`; enforce `totalRefundedMinor + amountMinor <= order.totalMinor`; enforce available stock check and true variant `unitCostMinor` on exchange orders; sort `variantId` before `FOR UPDATE` in `inspectReturnItems`. |
| **P4-03** | **P0** | **Finance** | **Fix Reconciliation Double-Posting, Paired Transfers & Cumulative Payments (`BIZ-03`, `BIZ-08`)** | Consolidate settlement reconciliation under `finance:reconcile`; prevent re-reconciling reconciled/voided batches; populate `settlement_batch_items`; make `void_batch` void the linked cashbook transaction; make `PATCH /finance/transactions` void both legs of paired transfers and protect paired legs in `edit_transaction`; compute cumulative paid amount in `recordOrderPayment`; add Zod schemas to `finance/actions`. |
| **P4-04** | **P1** | **Couriers & Finance & Plugins** | **Move External HTTP Calls Outside PostgreSQL Transactions (`BIZ-04`)** | Refactor `CouriersController`, `FinanceController`, `PluginsAndEventsController` so PostEx/Meta/webhook HTTP requests execute outside DB transactions, persisting results in short atomic transactions afterward. |
| **P4-05** | **P1** | **Orders & Inventory** | **Fix Stock Reservation, Concurrency Locking & Bulk/Import Workflows (`BIZ-07`)** | Reserve stock on bulk confirm, COD confirm, and CSV order import; add `FOR UPDATE` locks on `stock_transfers` and `purchase_orders` parent rows; prevent cancelling delivered orders in COD queue; void `order_advance` cashbook entry on order cancellation; fix `catalog/bulk` `price_percent` to update `product_variants.priceMinor`; implement bundle component stock reservation/deduction; exclude cancelled orders from velocity projection. |
| **P4-06** | **P1** | **Analytics & Customers** | **Fix Analytics P&L Truncation & Deduplicate Customer Endpoints (`BIZ-08`, `BIZ-10`)** | Compute `orderProfitability` totals across all matching orders before slicing top 120 for UI display; align `GET /api/v1/customers` and `/customers/directory` metrics and make VIP/COD thresholds workspace-configurable instead of hardcoded PKR/USD. |
| **P4-07** | **P2** | **Database Integrity & Indexing** | **Add Missing FKs, `CHECK` Constraints, Partial Uniques & Performance Indexes (`DB-03`, `DB-04`, `DB-05`)** | Single migration adding missing FKs, non-negative stock/money `CHECK`s, single-default partial unique indexes, `rma_number` unique index, case-insensitive email index, and missing `workspace_id`/`store_id`/join indexes; align `workspaces.feature_flags` default; move pagination/filtering in `listOrders`, `listAuditLogs`, `listMovements` into SQL. |
| **P4-08** | **P2** | **Settings & Integrations** | **Decouple API Keys from Out-of-Scope Commerce Sync UI** | Move API Key management cleanly into Settings/Developer Hub without building Shopify/WooCommerce sync; ensure `saved_views` enforces creator ownership or admin role on delete; add missing audit logs across remaining write endpoints. |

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
