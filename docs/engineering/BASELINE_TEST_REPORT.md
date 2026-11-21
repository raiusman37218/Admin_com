# CommerceOS — Baseline Build, Runtime & Test Report

**Execution Date:** 2026-11-21  
**Host Environment:** Windows · Node.js `v24.18.0` · npm `11.16.0`  
**Git Branch:** `feat/saas-platform-option-b` (uncommitted monorepo working tree)  
**Mode:** Strictly read-only / non-destructive verification (zero source code modified).

---

## 1. Executive Baseline Summary

| Check Category | Command / Probe | Result | Notes |
|---|---|---|---|
| Shared Package Build | `npm run build:shared` | **PASS** (exit `0`) | `tsc -p tsconfig.json` succeeded cleanly |
| API Build | `npm run build:api` | **PASS** (exit `0`) | `tsc -p tsconfig.json` succeeded cleanly |
| Worker Build | `npm run build:worker` | **PASS** (exit `0`) | `tsc -p tsconfig.json` succeeded cleanly |
| Web Build | `npm run build:web` | **PASS** (exit `0`) | Next.js `15.5.20` compiled in 31.0s; 21 routes built (`103 kB` shared First Load JS) |
| Shared Unit Tests | `npm test --workspace=@commerce-os/shared` | **PASS** (`6/6`, `253ms`) | Pure unit tests |
| API Test Suite | `npm test --workspace=@commerce-os/api` | **PASS** (`18/18`, `3.88s`) | Pure unit + NestJS decorator metadata reflection only (**0 DB/HTTP tests**) |
| Worker Test Suite | *(none configured)* | **MISSING** (`0` tests) | No `test` script or test files in `apps/worker` |
| Web Test Suite | *(none configured)* | **MISSING** (`0` tests) | No `test` script or test files in `apps/web` |
| PostgreSQL Connectivity | Read-only `postgres.js` query via `.env` | **CONNECTED (WITH CRITICAL SECURITY WARNING)** | Connected to Neon `PostgreSQL 18.7`; 6/6 migrations applied; 60 tables + 1 view present; **WARNING: role `neondb_owner` has `rolbypassrls = true`** |
| Redis / Valkey Connectivity | TCP Port `6379` check | **OFFLINE** | Port `6379` not listening; `redis-cli` & `docker` not installed on PATH; API runs in memory fallback mode |
| Cloudflare R2 Config | `.env` key presence check | **NOT CONFIGURED** | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_PUBLIC_BASE_URL` unset in `.env` |
| SMTP Config | `.env` key presence check | **NOT CONFIGURED** | `SMTP_*` unset in `.env` |
| Running Local Processes | TCP Port scan (`3000`, `4000`, `5432`, `6379`) + HTTP probe | **DEGRADED / STALLED ON `:4000`** | Ports `3000`, `4000`, `5432` listening; `GET http://127.0.0.1:4000/api/v1/health` timed out after 5s |

---

## 2. Build Verification Details

### 2.1 TypeScript & Next.js Builds
All 4 workspaces compile without TypeScript or bundler errors:
- `@commerce-os/shared`: `tsc -p tsconfig.json` -> exit `0`
- `@commerce-os/api`: `tsc -p tsconfig.json` -> exit `0`
- `@commerce-os/worker`: `tsc -p tsconfig.json` -> exit `0`
- `@commerce-os/web`: `next build` (Next.js `15.5.20`) -> exit `0` (21 routes: 19 static prerendered pages + 2 dynamic routes `/api/v1/[...path]` and `/invite/[token]`).

*Note:* `apps/web/package.json` declares `"next": "^15.1.3"` while lockfile/node_modules resolved `15.5.20`. `apps/web` is plain JavaScript (`.js`/`.mjs`) with no ESLint/TypeScript test script configured.

---

## 3. Automated Test Suite Inventory (24 Tests / 9 Files)

### 3.1 `@commerce-os/shared` (1 file, 6 tests — 6 PASS, 0 FAIL)
| File | Test Case | Duration | Coverage Scope |
|---|---|---:|---|
| `packages/shared/src/shared.test.ts` | RBAC grants `finance:read` to staff only when explicitly assigned and supports legacy keys | 4.3ms | Unit (`rbac.ts`) |
| `packages/shared/src/shared.test.ts` | Money minor-unit math avoids floating-point drift across currencies | 51.9ms | Unit (`money.ts`) |
| `packages/shared/src/shared.test.ts` | Courier status normalizer distinguishes Out For Delivery from Delivered | 0.9ms | Unit (`courier-adapter.ts`) |
| `packages/shared/src/shared.test.ts` | CSV serializer neutralizes spreadsheet formula injection | 0.5ms | Unit (`csv.ts`) |
| `packages/shared/src/shared.test.ts` | Order lifecycle enforces draft-only hard delete and canonical transitions | 0.8ms | Unit (`order-lifecycle.ts`) |
| `packages/shared/src/shared.test.ts` | CSV parser handles quoted commas, BOM, and escaped quotes | 0.6ms | Unit (`csv.ts`) |

### 3.2 `@commerce-os/api` (8 files, 18 tests — 18 PASS, 0 FAIL)
| File | Test Case | Duration | Test Kind |
|---|---|---:|---|
| `src/common/crypto.service.test.ts` | Encrypts and decrypts credentials with AES-256-GCM | 28.1ms | Pure unit |
| `src/common/crypto.service.test.ts` | Hashes & verifies passwords in constant time | 367.3ms | Pure unit |
| `src/common/crypto.service.test.ts` | Verifies HMAC-SHA256 webhooks (hex & base64) and blocks SSRF private URLs | 3.4ms | Pure unit |
| `src/common/tenant-scope.test.ts` | `resolveScopedStoreIds` enforces `allowedStoreIds` in All Stores mode | 4.5ms | Pure unit |
| `src/common/tenant-scope.test.ts` | `assertStoreAllowed` throws `ForbiddenException` for sibling store records | 2.9ms | Pure unit |
| `src/modules/finance/finance-report.service.test.ts` | Computes canonical report & excludes internal transfers from cash in/out | 26.8ms | Pure unit (fixtures) |
| `src/modules/integrations/adapters.test.ts` | Resolves 4 platform adapters and verifies Shopify webhook *(out-of-scope adapter)* | 16.7ms | Pure unit |
| `src/phase0-routes.test.ts` | No stacked NestJS decorators — HTTP verb+path distinct | 8.4ms | Decorator reflection |
| `src/phase0-routes.test.ts` | RBAC permissions declared on sensitive Phase 0 endpoints | 4.9ms | Decorator reflection |
| `src/phase0-routes.test.ts` | `RedisService` enforces in-memory rate limits & local SSE fallback offline | 30.3ms | Pure unit |
| `src/phase1-foundation.test.ts` | Phase 1 routes registered for Auth invites, Workspaces, Catalog, Orders, Inventory | 7.4ms | Decorator reflection |
| `src/phase1-foundation.test.ts` | Phase 1 RBAC permissions & constructor DI metadata integrity | 4.6ms | Decorator reflection |
| `src/phase2-crm-ops.test.ts` | Phase 2 routes registered with exact RBAC permissions | 12.3ms | Decorator reflection |
| `src/phase2-crm-ops.test.ts` | Phase 2 controllers have clean constructor DI metadata | 0.8ms | Decorator reflection |
| `src/phase2-crm-ops.test.ts` | Phase 2 phone/email normalization and Customer CRM scoring logic | 2.1ms | Pure unit |
| `src/phase3-analytics.test.ts` | Phase 3 routes registered for 11-Report Analytics, Finance, Notifications, Security/2FA | 9.8ms | Decorator reflection |
| `src/phase3-analytics.test.ts` | `Phase3AnalyticsAndFinanceController` constructor DI metadata integrity | 0.6ms | Decorator reflection |
| `src/phase3-analytics.test.ts` | Phase 3 multi-currency FX conversion and RFC 6238 TOTP 2FA verification | 9.0ms | Pure unit |

---

## 4. Critical Test Coverage Gaps

Even though `npm test` reports 24/24 green, **real runtime verification coverage is near zero**:
1. **0 HTTP / NestJS Integration Tests:** No controller method is ever executed in a test (`phase0..3` tests only read TypeScript decorator metadata via `Reflect.getMetadata`).
2. **0 Database / PostgreSQL / RLS Isolation Tests:** Tenant RLS, `withTenant`, migrations, triggers, constraints, optimistic locking (`orders.version`), idempotency keys, and `FOR UPDATE` stock locking are completely untested against PostgreSQL.
3. **0 Security Guard & Filter Tests:** `AuthTenantGuard`, `CsrfGuard`, `GlobalHttpExceptionFilter`, `R2StorageService`, `AuditService`, and `QueuesService` have zero tests.
4. **0 Business Workflow Tests:** Order creation -> reservation -> courier booking -> fulfillment -> return -> QC restock -> refund -> settlement reconciliation has never been tested end-to-end (which hid critical bugs like `BIZ-01`, `BIZ-02`, `BIZ-03`, `SEC-01`, `SEC-02`).
5. **0 Worker Tests (`apps/worker`):** None of the 5 BullMQ processors have tests.
6. **0 Frontend Tests (`apps/web`):** Zero component, hook, proxy, or Playwright E2E tests.

---

## 5. Live Environment & Database Diagnostics

### 5.1 Environment Configuration Audit (Keys Only — Values Redacted)
- **`.env` (Present — Incomplete):** Sets only `NODE_ENV`, `API_PORT`, `APP_BASE_URL`, `API_INTERNAL_URL`, `CORS_ALLOWED_ORIGINS`, `DATABASE_URL` (Neon pooler host), `DATABASE_ADMIN_URL`.
  - **Missing from `.env`:** `REDIS_URL`, `AUTH_SECRET`, `ENCRYPTION_MASTER_KEY`, `SESSION_TTL_HOURS`, `TRUST_PROXY`, `R2_*`, `SMTP_*`, `WORKER_CONCURRENCY`, `COURIER_SYNC_CRON`.
- **`.env.local` (Present — Legacy):** Contains obsolete Supabase storefront variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SESSION_SECRET`, `ADMIN_PASSWORD`, `POSTEX_API_TOKEN`, `META_CAPI_ACCESS_TOKEN`). Note that `apps/api/src/config/env.ts` still loads `.env.local` automatically.

### 5.2 Live PostgreSQL Probe (Read-Only)
- **Server:** Neon PostgreSQL `18.7` (`ep-withered-moon-a1t4a94k-pooler.ap-southeast-1.aws.neon.tech`, database `neondb`).
- **Connected Role:** `neondb_owner` (`rolsuper = false`, **`rolbypassrls = true`** — **CRITICAL: RLS is bypassed!**).
- **Applied Migrations (`_commerce_os_migrations`):** 6/6 (`0000` through `0005`).
- **Schema Objects:** 60 public tables (59 domain + `_commerce_os_migrations`), 1 view (`supplier_bill_balances`).
- **Live RLS Inspection (`pg_class` / `pg_policy`):**
  - 56 tables have `relrowsecurity = true`, `relforcerowsecurity = true`, `policies >= 1`.
  - 4 tables have no RLS: `_commerce_os_migrations`, `sessions`, `users`, `workspaces`.
