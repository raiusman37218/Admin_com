# CommerceOS — Phase 6 Quality Assurance & Verification Report

**Execution Date:** 2026-11-21  
**Host Environment:** Windows · Node.js `v24.18.0` · npm `11.16.0`  
**Database Verified:** Neon PostgreSQL `18.7` (`ep-withered-moon-a1t4a94k-pooler.ap-southeast-1.aws.neon.tech`)  
**Total Automated Tests Passed:** **65 / 65** (**48** Unit Tests + **17** Live PostgreSQL & Fastify Integration Tests, **0** failed, **0** skipped)

---

## 1. Executive QA Summary

| Workspace / Suite | Command | Passed | Failed | Scope Verified |
|---|---|---|---|---|
| **Monorepo Build (`@commerce-os/*`)** | `npm run build` | **4 / 4** | **0** | TypeScript 5.8 (`shared`, `api`, `worker`) + Next.js 15.5.20 (`21/21` routes) |
| **`@commerce-os/shared` Unit** | `npm run test --workspace=@commerce-os/shared` | **7 / 7** | **0** | RBAC scopes, minor-unit money math, courier status normalizer, CSV injection defense, order lifecycle state machine, Neon PG URL normalization |
| **`@commerce-os/api` Unit** | `npm run test --workspace=@commerce-os/api` | **29 / 29** | **0** | AES-256-GCM crypto, scrypt, HMAC/SSRF, store scope, finance P&L service, decorator route integrity, R2 AVIF/presign validation, Redis SSE refcounting & `userId` isolation, CSRF, TOTP replay/recovery codes, customer scoring |
| **`@commerce-os/worker` Unit** | `npm run test --workspace=@commerce-os/worker` | **7 / 7** | **0** | DNS/CGNAT/IPv6 SSRF guard, PostEx `processCourierSync` (`shipment_events`, delivery stock deduction, SSE, `onOrderDelivered`), webhook fan-out & retry idempotency, 3 email templates, parameterized maintenance cleanup, tampered GCM auth tags |
| **`@commerce-os/web` Unit & Proxy** | `npm run test --workspace=@commerce-os/web` | **5 / 5** | **0** | `extractApiError` (`FE-05`), `formatCurrency` decimal/compact/NaN safety (`FE-07`), `orderPrintTemplates` XSS escaping, Next.js `/api/v1/[...path]` proxy (GET/HEAD/POST/multi-cookie/SSE/redirect/abort/502), frontend RBAC/shell/SSE invariants |
| **Live PostgreSQL + Fastify Integration** | `npm run test:integration` | **17 / 17** | **0** | Real `AppModule` + Fastify + Neon PostgreSQL 18.7 across `P6-01`, `P6-02`, `P6-03`, `P6-04`, `P6-06` |

---

## 2. Live Integration Suites (`17 / 17` Pass)

### 2.1 `P6-01` — PostgreSQL FORCE RLS, Cross-Tenant & Store Isolation ([`tenant-store-isolation.integration.spec.ts`](file:///d:/admin_com/apps/api/src/integration/tenant-store-isolation.integration.spec.ts))
- **`P6-01A` Engine-Level PostgreSQL `FORCE ROW LEVEL SECURITY` (`commerce_rls_verify NOLOGIN NOBYPASSRLS`):**
  - Proved bare `SELECT` queries (no `WHERE` clause) on `orders`, `products`, `customers`, `finance_transactions`, `inventory_levels`, `notifications`, and `workspaces` under Workspace A return zero Workspace B rows.
  - Proved cross-workspace `UPDATE` and `DELETE` affect `0` rows and cross-workspace `INSERT` into `notifications` fails with PostgreSQL RLS error `42501`.
  - Proved defensive platform-only RLS on `sessions` and `auth_challenges` returns `0` rows when `app.platform_bypass = 'false'`.
  - *Operational Note for Phase 7:* Runtime `.env` `DATABASE_URL` currently still connects as `neondb_owner` (`rolbypassrls = true`); switching runtime `DATABASE_URL` to a dedicated `NOBYPASSRLS` `commerce_app` role activates this DB enforcement on every live request without application code changes.
- **`P6-01B` HTTP Cross-Workspace Spoofing:** Verified spoofing foreign `X-Workspace-Id` returns `403` across `/orders`, `/catalog`, `/finance/overview`, and `/customers`.
- **`P6-01C` Store-Level Member Isolation:** Verified store-restricted manager in `X-Store-Id: all` mode only reads Store 1 records (omitting Store 2 products/orders) and receives `403` on foreign `X-Store-Id`, `POST /auth/switch-context`, and sibling-store order mutations.

### 2.2 `P6-02` — Security, Mandatory 2FA, Invite ATO, API Keys, CSRF & Rate Limits ([`security-auth.integration.spec.ts`](file:///d:/admin_com/apps/api/src/integration/security-auth.integration.spec.ts))
- **`P6-02A` Mandatory TOTP 2FA Login Challenge:** Verified `POST /auth/login` with 2FA enabled returns `requires2fa: true` and **never** issues a `commerce_os_session` cookie prior to `POST /auth/2fa/verify`, rejects wrong codes (`401`), blocks reusing the same TOTP time-step (replay protection), burns single-use recovery codes, and requires password + code to disable 2FA.
- **`P6-02B` Invitation ATO Prevention:** Verified `POST /auth/accept-invite` rejects token-only or wrong-password attempts for existing accounts (`401`) and accepts only with valid credential proof.
- **`P6-02C` API Keys:** Verified privilege-escalation scope granting returns `403`, valid scoped `cos_live_...` keys authenticate `orders:read`, foreign `X-Store-Id` returns `403`, and security routes block API keys (`403`).
- **`P6-02D` Fail-Closed CSRF & Bearer Guard:** Verified missing `Origin`/`Sec-Fetch-Site` returns `403`, cross-origin `Origin` returns `403`, and invalid non-`cos_` `Authorization: Bearer` headers alongside a cookie fail closed (`401`) without falling back to cookies.
- **`P6-02E` Sibling Session Revocation & Forgot-Password Throttling:** Verified password change immediately invalidates prior active sessions (`401`) while keeping the active session alive (`200`), and confirmed 6th `forgot-password` request triggers `429 Too Many Requests`.

### 2.3 `P6-03` — Inventory Concurrency, Optimistic Locking & Order/RMA Lifecycle ([`inventory-order-lifecycle.integration.spec.ts`](file:///d:/admin_com/apps/api/src/integration/inventory-order-lifecycle.integration.spec.ts))
- **`P6-03A` Parallel Checkout Race (`FOR UPDATE`):** 5 parallel `Promise.all` `POST /api/v1/orders` calls against stock `2` produced **2 x `201 Created`** and **3 x `409 Conflict`**, finishing with `on_hand = 2, reserved = 2` (zero oversell).
- **`P6-03B` Idempotency & Optimistic Locking:** Duplicate `idempotencyKey` retries returned the same order without double-reserving stock; stale `expectedVersion` returned `409 Conflict`.
- **`P6-03C` End-to-End Order & RMA Lifecycle:** Verified `draft` (unreserved) -> `confirmed` (reserved `2`) -> manual courier booking (`on_hand` `10 -> 8`, `reserved -> 0`, `order_fulfillments` + `shipment_events`) -> `mark_delivered` (`order_status = delivered`, `cogs_snapshot_minor = 160000`) -> delivered cancellation blocked (`400`) -> RMA + QC `restock` (`on_hand` `8 -> 9`) -> cumulative refund cap blocking over-refund (`400`) -> OOS exchange blocked (`409`) and valid exchange capturing true `unitCostMinor`.
- **`P6-03D` Cancellation Stock Restore & Advance Void:** Verified cancelling an undelivered booked order restores `on_hand` back to `5` and voids the `customer_advance` transaction in `finance_transactions`.
- **`P6-03E` Concurrent Double-Receive Prevention:** Parallel `Promise.all` receives on both an `in_transit` stock transfer and a purchase order each resulted in **1 success + 1 rejection**, crediting destination stock once (`2 + 3 = 5`).

### 2.4 `P6-04` — Finance Reconciliation, Payments & Courier Webhooks ([`finance-courier.integration.spec.ts`](file:///d:/admin_com/apps/api/src/integration/finance-courier.integration.spec.ts))
- **`P6-04A` Paired Transfers:** Verified editing or voiding either leg synchronizes both `transfer_out` and `transfer_in` rows via `transfer_group_id`.
- **`P6-04B` Cumulative Payments & Settlement Batches:** Verified partial + final order payments transition `orders.paymentStatus` (`Partially Paid` -> `Paid`), verified `POST /finance/settlements/reconcile` populates `settlement_batch_items`, blocks double-reconciliation (`409`), and `void_batch` voids the linked cashbook receipt and resets `courier_settlements`.
- **`P6-04C` Courier Webhook HMAC:** Verified forged HMAC signature returns `401` and valid HMAC-SHA256 updates `orders`, `order_fulfillments`, and persists `shipment_events`.

### 2.5 `P6-06` — Index Verification, Performance Smoke & 250-Order P&L ([`performance.integration.spec.ts`](file:///d:/admin_com/apps/api/src/integration/performance.integration.spec.ts))
- Verified migration `0007` indexes (`inventory_locations_one_default_per_store_uniq`, `courier_accounts_one_default_per_ws_uniq`, `users_email_lower_idx`, `orders_ws_status_idx`, `finance_txn_transfer_group_idx`) exist in `pg_indexes`.
- **Observed Timings (250 seeded delivered orders on remote Neon `ap-southeast-1`):**
  - `EXPLAIN (ANALYZE, FORMAT JSON)` filtered orders query: **`0.219 ms`**
  - `GET /api/v1/orders?page=1&pageSize=50`: **`4768 ms`** (`50` page rows, `total: 250`)
  - `GET /api/v1/analytics/reports?period=30`: **`9196 ms`** (`deliveredRevenue: 25000`, `cogs: 10000`, `discounts: 1250`, detail slice `120` — proving zero 120-row truncation on P&L totals).

---

## 3. Defects Caught & Fixed During Phase 6 QA
1. **Multi-Workspace Session Store Leakage (`AuthTenantGuard`):** Fixed [`auth-tenant.guard.ts`](file:///d:/admin_com/apps/api/src/common/guards/auth-tenant.guard.ts#L252-L258) so overriding `X-Workspace-Id` across workspaces without sending `X-Store-Id` does not reuse `session.activeStoreId` from the previous workspace and falsely reject with `403`.
2. **P&L Frozen Delivery COGS Snapshot (`Phase3AnalyticsAndFinanceController`):** Updated [`phase3-analytics.controller.ts`](file:///d:/admin_com/apps/api/src/modules/analytics/phase3-analytics.controller.ts#L836-L848) Report 11 (`pnlAndTaxSummary`) to honor frozen `orders.cogsSnapshotMinor` on delivered orders while preserving line-item COGS fallback when no snapshot exists.
3. **Database Hygiene:** Verified `0` leftover `QA Workspace %` or `qa-%@test.commerceos.local` rows remain in PostgreSQL after test teardown.
