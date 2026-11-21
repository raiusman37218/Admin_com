# CommerceOS — Feature Inventory & Readiness Matrix

**Audit Date:** 2026-11-21  
**Status Legend:**
- **Complete and verified** — End-to-end implementation exists, business logic is sound, and automated tests verify live behavior.
- **Implemented but unverified** — Full UI + API + DB implementation exists with no major known defects, but lacks automated integration/E2E verification.
- **Partially implemented** — Core structure exists, but significant workflow steps, validations, UI bindings, or edge cases are missing or stubbed.
- **Missing** — Feature is absent from backend, database, and/or frontend.
- **Broken** — Feature has a critical functional defect, security flaw, or unreachable UI preventing safe production use.
- **Duplicated** — Multiple overlapping endpoints or UI workspaces implement the same capability inconsistently.
- **Deprecated / Out of Scope** — Legacy or explicitly excluded from active CommerceOS roadmap.

---

## 1. Security, Authentication & Tenancy

| Feature | Classification | Backend / DB | Frontend | Key Findings & Gaps |
|---|---|---|---|---|
| Workspace Registration | **Implemented but unverified** | `POST /api/v1/auth/register` | `AdminLogin.js` | Bootstraps user, workspace, roles, store, warehouse, 3 finance accounts, session. Rate-limited by IP (spoofable via `CF-Connecting-IP`). Zero integration tests. |
| Email/Password Login | **Broken** | `POST /api/v1/auth/login` | `AdminLogin.js` | **Completely ignores `users.twoFactorEnabled`** — issues full session cookie without TOTP challenge. No login audit log; no per-account lockout; `[object Object]` error parsing bug in `AdminLogin.js`. |
| Session Lifecycle & Logout | **Partially implemented** | `sessions` table, `POST /api/v1/auth/logout` | `AdminDashboard.js` | Revocable opaque cookies work, but no session rotation, no active-session listing/revocation UI/API, and `clearCookie` omits `COOKIE_DOMAIN`. |
| Password Change | **Broken** | `POST /api/v1/security/change-password` | `NotificationsAndSecurityDrawer.js` | **UI unreachable** (drawer inside orphaned `WorkspaceBar.js`). API does not revoke other sessions on password change and permits API-key calls. |
| Password Reset (Forgot Password) | **Missing** | None | None | No reset token table, email flow, API endpoints, or login reset UI. |
| TOTP 2FA Setup, Enable & Disable | **Broken** | `POST /api/v1/security/2fa/{setup,enable,disable}` | `NotificationsAndSecurityDrawer.js` | **UI unreachable**. `setup` overwrites active secret without re-auth (15-byte secret); `disable` requires zero password/TOTP verification; accessible via API keys; no backup codes or replay protection; **never enforced at login**. |
| Team Invitations & Acceptance | **Broken** | `POST /api/v1/team/invitations`, `GET /api/v1/auth/invitations/:token`, `POST /api/v1/auth/accept-invite` | `SettingsWorkspace.js`, `app/invite/[token]/page.js` | **CRITICAL Account Takeover**: `accept-invite` logs in existing users with NO password/session check using the raw token returned to the inviter. Also invitation email job payload mismatches worker template. |
| API Key Authentication & Management | **Partially implemented** | `api_keys`, `AuthTenantGuard`, `GET/POST/DELETE /api/v1/api-keys` | `IntegrationsWorkspace.js` | Bearer `cos_...` lookup works, but `POST /api/v1/api-keys` allows privilege escalation (granting scopes caller doesn't hold), skips `storeId` ownership check, and invalid `X-Store-Id` widens scope to all stores. |
| RBAC & Custom Roles | **Complete and verified** | `packages/shared/src/rbac.ts`, `roles` table, `WorkspacesController` | `SettingsWorkspace.js`, `AdminDashboard.js`, `CommandPalette.js` | Fixed in Phase 3: Frontend `AdminDashboard.js` (`canUseAdminArea`, `navPermissionMap`), `MobileBottomNav`, and `CommandPalette` now use `@commerce-os/shared` `hasPermission()` with canonical colon scopes (`"orders:read"`, `"orders:export"`, `"couriers:read"`, etc.). |
| Multi-Workspace & Multi-Store Switching | **Complete and verified** | `POST /api/v1/auth/switch-context`, `AuthTenantGuard` | `AdminDashboard.js` topbar (`tenantContext.js`) | Fixed in Phases 2 & 3: `switch-context` validates `storeId` membership; `AuthTenantGuard` enforces `roleOverrideId` intersection in `X-Store-Id: all`; `tenantContext.js` checks `res.ok`, rolls back headers on failure, and surfaces `switchError` in the shell. |
| Tenant Isolation & PostgreSQL FORCE RLS | **Partially implemented** | `DatabaseService.withTenant`, 56/59 tables with FORCE RLS | `apiClient.js` headers | 56 `workspace_id` tables have FORCE RLS, **but** live Neon role `neondb_owner` has `BYPASSRLS=true` (nullifying RLS!). `workspaces`, `users`, `sessions` have no RLS. `PATCH/DELETE /api/v1/team/:memberId` mutates global `users` & revokes cross-workspace sessions. |
| Store-Level Isolation | **Partially implemented** | `tenant-scope.ts` | `tenantContext.js` | Core catalog/orders/couriers enforce `allowedStoreIds`, but **12+ endpoints** (`settings`, `subscribers`, `finance/overview`, `finance/transactions`, `analytics/overview`, `analytics/reports`, `finance/completeness`, `notifications`, `events`, `integrations`, `inventory/transfers` target store, `stream` SSE) leak sibling-store data. |
| CSRF Protection | **Partially implemented** | `CsrfGuard` | None in `apiClient.js` | Fail-open if `Origin` & `Sec-Fetch-Site` headers are absent; bypassable via dummy `Authorization: Bearer x` + cookie fallback. |
| SSRF Protection | **Partially implemented** | `CryptoService.assertSafeExternalUrl`, worker `assertSafeWebhookUrl` | N/A | Regex hostname check only — bypassable via DNS resolution, Docker service hostnames, IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`), `[::]`, CGNAT, and HTTP redirects. |
| Rate Limiting | **Partially implemented** | `RedisService.checkRateLimit` | N/A | Only applied to `/auth/login` and `/auth/register`; spoofable via `CF-Connecting-IP`; unbounded in-memory Map fallback; non-atomic `INCR`+`EXPIRE`. |
| Audit Logs | **Partially implemented** | `audit_logs` + append-only trigger, `GET /api/v1/audit-logs` | `SettingsWorkspace.js` | Append-only trigger works, **but deadlocks `ON DELETE CASCADE`/`SET NULL` FKs on user/workspace delete**. Many mutating endpoints omit audit logging. |
| Secure File Uploads (Cloudflare R2) | **Partially implemented** | `UploadsController`, `R2StorageService` | `AdminDashboard.js` | Multipart upload validates magic bytes (AVIF check too loose), but throws 500 if R2 unconfigured. Presigned PUT has no `ContentLength` limit or magic-byte check. |

---

## 2. Core CommerceOS Business Modules

### 2.1 Catalog (`CatalogController`, `AdminDashboard.js`)
| Feature | Classification | Notes |
|---|---|---|
| Product CRUD & Variants | **Implemented but unverified** | Full CRUD + variant options/colors/sizes; lacks Zod validation on product payload; still inside `AdminDashboard.js`; contains legacy Pakistani apparel ("Kurtis") defaults. |
| Product Types & Bundles | **Partially implemented** | Schema supports `productType` (`simple`, `variable`, `bundle`, `digital`) and `bundleItems` JSONB; bundle component stock deduction on order creation/fulfillment is not implemented. |
| Categories (Hierarchy + Visibility + SEO) | **Implemented but unverified** | Tree & table views, archive/delete, Zod validated; still inside `AdminDashboard.js`. |
| Product Images | **Partially implemented** | Multipart R2 upload + URL input (hardcoded Cloudinary hints in UI); fails locally without R2 credentials. |
| Bulk Product Actions | **Partially implemented** | `POST /api/v1/catalog/bulk` works, but `price_percent` updates `products.basePriceMinor` only — leaves `product_variants.priceMinor` stale. |
| Product CSV Import / Export | **Partially implemented** | CSV import creates/updates SKUs, but ignores stock on updates and writes no `inventory_movements` on creates. |

### 2.2 Orders (`OrdersController`, `AdminDashboard.js`)
| Feature | Classification | Notes |
|---|---|---|
| Order Creation (Admin + Headless) | **Implemented but unverified** | Zod validated, idempotency key unique index, `FOR UPDATE` stock reservation, advance cashbook sync, webhook/email enqueue, SSE emit. |
| Order Editing & Optimistic Locking | **Partially implemented** | `PATCH /api/v1/orders/:id` checks `expectedVersion` when supplied, recalculates line deltas, but lacks top-level Zod schema and conflicts with `CrmAndOpsController` return status labels. |
| Order Lifecycle State Machine | **Partially implemented** | 14-state machine in `@commerce-os/shared` is unit-tested, but `cod/:orderId/action`, `couriers/shipments/:orderId/resolve`, and `seed.ts` bypass canonical status transitions or use mismatched Title-Case strings. |
| Stock Reservations & Fulfillment | **Broken** | `POST /api/v1/couriers/book/:orderId` sets `order_items.qty_fulfilled = quantity` **without decrementing `inventory_levels.on_hand` or releasing `reserved`**, permanently preventing `OrdersController.fulfillOrderStock` from deducting inventory later! |
| Cancellation, Archiving & Draft Delete | **Partially implemented** | `cancel` releases reservations and blocks delivered orders, but skips optimistic lock check and does not void `order_advance` finance transaction. Hard delete properly limited to `draft`. |
| Bulk Order Operations | **Partially implemented** | Bulk confirm of `draft` orders does **not** reserve stock; emits no SSE events. |
| Saved Views | **Partially implemented** | CRUD works, but views are shared workspace-wide with no owner check (`DELETE /api/v1/saved-views/:id` lets any member delete another user's view). |
| Order CSV Import / Export | **Partially implemented** | Export streams up to 5,000 rows safely with OWASP formula neutralization. Import creates orders without linking customers, reserving stock, auditing, or emitting SSE. |
| Bulk Print / Workshop Slips / Invoices | **Implemented but unverified** | 833-line HTML print generator inside `AdminDashboard.js`; functional but coupled to apparel workshop terminology. |

### 2.3 Inventory & Warehousing (`InventoryController`, `AdminDashboard.js`, `MultiWarehouseWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Multi-Warehouse Locations | **Implemented but unverified** | CRUD + delete protection for default/non-empty warehouses; missing DB partial unique index for single default location; no Zod/audit. |
| Stock Levels (`on_hand`, `reserved`, `incoming`, `damaged`) & Adjustments | **Implemented but unverified** | `FOR UPDATE` row locking sorted by `variantId` in `PATCH /api/v1/catalog`; full movement ledger (`inventory_movements`). |
| Stock Transfers | **Partially implemented** | Full create/receive/cancel flow; **store isolation bug** (`toLocationId` not checked with `assertStoreAllowed`); missing `FOR UPDATE` on transfer header (double-receive race). |
| Purchase Orders (POs) | **Partially implemented** | Create/partial-receive/cancel with `incoming` tracking; missing `FOR UPDATE` on PO header/items (double-receive race); no Zod/audit. |
| Vendors, Raw Materials & Production Batches | **Implemented but unverified** | Manufacturing BOM + batch creation/void/add-cost + `ArticlePriceCalculator.js`; no Zod/audit; `add_cost` doesn't check cancelled status or recalculate unit cost. |
| Stock Velocity Projection | **Partially implemented** | `GET /api/v1/inventory/projection` works, but includes cancelled orders in 30-day velocity calculation. |

### 2.4 Customers & CRM (`CrmAndOpsController`, `OrdersController`, `CustomersCrmWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Customer Directory & CRUD | **Duplicated** | Both `GET /api/v1/customers` (`OrdersController`) and `GET /api/v1/customers/directory` (`CrmAndOpsController`) exist with inconsistent metric calculations and hardcoded PKR/USD VIP thresholds. |
| Customer 360 View | **Implemented but unverified** | Full profile, orders, addresses, communications, returns, refunds, COD history; caps store order scan at 500. |
| Segmentation & Scoring | **Implemented but unverified** | Custom + system segments, COD reliability scoring (unit-tested helper). |
| Duplicate Detection & Merge | **Implemented but unverified** | Phone/email normalization + transactional merge across orders, addresses, comms, returns, refunds, COD verifications. |
| Address Book & Communications Log | **Implemented but unverified** | Full CRUD on `customer_addresses` and logging to `customer_communications`. |
| Newsletter Subscribers | **Partially implemented** | List/delete works, but ignores `storeId`/`allowedStoreIds` (store isolation gap). |

### 2.5 COD Verification & Risk Management (`CrmAndOpsController`, `CodConfirmationWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| COD Verification Queue & Risk Scoring | **Implemented but unverified** | Risk scoring, duplicate order detection, confirm/hold/cancel queue UI & API. Hardcodes regional WhatsApp greeting and PKR/USD thresholds. |
| COD Confirm / Reject Actions | **Partially implemented** | Confirming a `draft` order does not reserve stock; `reject_cancel` can cancel delivered orders and omits `version` bump; no SSE emit. |
| Messaging Channel Accounts (WhatsApp/SMS) | **Partially implemented** | Credentials saved encrypted in `messaging_accounts`, **but `send_prompt` is a stub** — no actual WhatsApp/SMS provider dispatcher exists (UI only opens `wa.me` links). |

### 2.6 Shipping & Courier Operations (`CouriersController`, `ShippingHubWorkspace.js`, `AdminDashboard.js`)
| Feature | Classification | Notes |
|---|---|---|
| Courier Account Management | **Duplicated** | Implemented in both `ShippingHubWorkspace.js` (`carriers` tab) and legacy `CouriersPanel` inside `AdminDashboard.js`. AES-256-GCM credentials work. |
| PostEx Integration (Book, Track, Cities, Pickup, Settlements) | **Partially implemented** | `PostExCourierAdapter` implements all 5 API calls cleanly. However, `CouriersController` runs external HTTP inside DB transactions, booking corrupts inventory fulfillment (`qtyFulfilled` set without stock deduction), and sync doesn't write `shipment_events`. |
| Manual / In-House Rider Courier | **Implemented but unverified** | `ManualCourierAdapter` generates `MAN-...` tracking numbers; lacks manual tracking status progression UI/endpoints beyond NDR resolution. |
| Smart Routing | **Partially implemented** | Recommends carrier based on routing rules in `GET /api/v1/couriers/operations`, not auto-enforced on booking. |
| Partial Shipment Booking | **Partially implemented** | `order_fulfillment_items` table exists and is populated on booking, but `bookOrderShipment` marks all/requested items fulfilled without inventory deduction. |
| Tracking Sync & Persistent Shipment Events | **Broken** | Worker `processCourierSync`, `POST /api/v1/couriers/operations`, and `POST /api/v1/webhooks/courier/:provider/:accountId` update `orders` **without inserting rows into `shipment_events` or updating `order_fulfillments`**. |
| NDR Resolution | **Partially implemented** | Local DB status & `shipment_events` logging work; never dispatches re-attempt/RTO commands back to PostEx; `mark_delivered` skips COGS snapshot & stock deduction. |
| Courier Ops UI | **Duplicated** | Both `ShippingHubWorkspace.js` (`/shipping`) and legacy `CourierOperationsPanel` (`/courier-ops`) + `CouriersPanel` (`/couriers`) exist. |

### 2.7 Returns, Refunds & Exchanges (`CrmAndOpsController`, `OrdersController`, `ReturnsRmaWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Return RMA Creation & Lifecycle | **Duplicated / Partially implemented** | `CrmAndOpsController` (`returnStatus: "Requested" / "Inspected" / "Refunded"`) and `OrdersController` (`RETURN_TRANSITIONS`: `"Return Requested" / "Refund processed"`) use **incompatible status strings**, causing `AnalyticsController` to miss refunds! |
| Item Inspection, QC & Restock/Damaged | **Implemented but unverified** | `POST /api/v1/returns/:id/inspect` adjusts `on_hand` / `damaged` with `FOR UPDATE` (needs variant sort order to prevent deadlocks). |
| Refund Processing | **Broken** | `POST /api/v1/returns/:id/refund` posts cashbook outflow and creates `refunds` row, **but never caps cumulative refunds against `order.totalMinor`** (allows unlimited over-refunding). |
| Exchanges | **Broken** | `POST /api/v1/returns/:id/exchange` reserves replacement stock **without checking available stock** (allows overselling) and hardcodes `unitCostMinor: 0`. |

### 2.8 Finance & Accounting (`FinanceController`, `FinanceReportService`, `Phase3AnalyticsAndFinanceController`, `FinanceWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Finance Accounts, Transactions, Transfers & Expenses | **Partially implemented** | `FinanceReportService` core P&L/cash math is unit-tested. Gaps: `PATCH /api/v1/finance/transactions` fails to void paired transfer legs; `edit_transaction` can break double-entry; `finance_transactions` queries ignore `storeId`; 14-action endpoint lacks Zod validation. |
| Supplier Bills & Balance View | **Implemented but unverified** | `supplier_bill_balances` SQL view (`security_invoker = true`) + bill creation/payment actions. |
| Marketing Campaigns | **Partially implemented** | CRUD & ROAS calculations exist; lacks `storeId` scoping. |
| Order Payments (`payments` table) | **Partially implemented** | `POST /api/v1/finance/payments` records payment + cashbook entry, but marks order `Paid` vs `Partially Paid` based only on current payment rather than cumulative payments. |
| Tax Rules & Multi-Currency FX Rates | **Implemented but unverified** | CRUD + FX conversion helper (unit-tested); tax rates not automatically applied during order creation; lacks store isolation on reads/deletes. |
| Courier Settlements & Bank Reconciliation | **Duplicated / Broken** | Two overlapping endpoints (`POST /api/v1/finance/settlements/reconcile` under `finance:reconcile` vs `POST /api/v1/finance/reconcile-batch/:batchId` under `finance:write`). `reconcile-batch` allows duplicate reconciliation of already reconciled/voided batches! `void_batch` does not void linked cashbook transaction! `settlement_batch_items` is never written. |

### 2.9 Analytics & Reporting (`AnalyticsController`, `Phase3AnalyticsAndFinanceController`, `DashboardWorkspace.js`, `AnalyticsSuiteWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Executive Dashboard KPIs | **Implemented but unverified** | `GET /api/v1/analytics/overview` + `DashboardWorkspace.js`. Store-isolation gaps on `pixel_events` & `order_returns`; misses `CrmAndOpsController` `"Refunded"` status. |
| 11-Report Analytics Suite (Sales, Funnel, COD/RTO, Products, Categories, Inventory, Cohorts, Courier SLA, ROAS, Returns, P&L/Tax) | **Partially implemented** | Rich UI & API in `AnalyticsSuiteWorkspace.js` + `GET /api/v1/analytics/reports`. **Security/accuracy bugs**: exposes financial op-ex/P&L under `dashboard:read` without checking `finance:read`; truncates `orderProfitability` to 120 orders before summing P&L totals; ignores `storeId` on 5 tables. |

### 2.10 Settings, Administration, Plugins, Events & Realtime
| Feature | Classification | Notes |
|---|---|---|
| Workspace, Store, Team, Roles & Audit Settings | **Implemented but unverified** | Full 9-tab `SettingsWorkspace.js`. Missing `maxMembers` enforcement, `storeIds` ownership validation, and last-owner deletion guard. |
| System Health Diagnostics | **Partially implemented** | Real DB/Redis/R2/BullMQ checks, but `securityAudit` array is 100% hardcoded `"ok"`. |
| Guided Onboarding & Notifications Drawer | **Complete and verified** | `GET/POST /api/v1/notifications`, `GET /api/v1/security/onboarding` | `NotificationsAndSecurityDrawer.js`, `AdminDashboard.js` | Fixed in Phases 2 & 3: Mounted directly in `.adminTopActions` of `AdminDashboard.js`, subscribed to live `notification.created` SSE events, and scoped by `userId`/`storeId` in the API. |
| Plugins & Outbound Webhooks | **Partially implemented** | UI + CRUD + worker delivery exist, but worker uses `Authorization` header instead of `X-CommerceOS-Secret`, live test runs external `fetch` inside DB tx without secret header, and retries duplicate delivery across multiple plugins (scheduled for Phases 4 & 5). |
| Meta Pixel & CAPI Events | **Implemented but unverified** | `EventsWorkspace.js` + `GET /api/v1/events` + `POST /api/v1/events/test`; store isolation enforced in Phase 2; external Meta fetch inside DB tx scheduled for Phase 4. |
| Realtime SSE Stream | **Complete and verified** | `RealtimeController`, `RedisService` | `tenantContext.js`, `NotificationsAndSecurityDrawer.js`, `AdminDashboard.js` | Fixed in Phases 1–3: `tenantContext.js` subscribes to all 10 `RealtimeEventType` events with a `subscribeRealtime` listener registry + sequence counter; Redis subscriber refcounting prevents cross-tab drops; store isolation enforced on `/api/v1/stream`. |

---

## 3. Deprecated / Explicitly Out-of-Scope Items

| Item | Classification | Existing Footprint | Action Policy |
|---|---|---|---|
| **Shopify Adapter & Sync** | **Out of Scope (Removed from Backlog)** | `apps/api/src/modules/integrations/adapters/shopify.adapter.ts`, `IntegrationsWorkspace.js` | Do NOT implement or extend. Preserve existing files/schema until dependencies are cleanly decoupled. |
| **WooCommerce Adapter & Sync** | **Out of Scope (Removed from Backlog)** | `apps/api/src/modules/integrations/adapters/woocommerce.adapter.ts`, `IntegrationsWorkspace.js` | Do NOT implement or extend. Preserve existing files/schema until dependencies are cleanly decoupled. |
| **External Commerce Sync Worker (`commerce-sync`)** | **Out of Scope (Stub)** | `processCommerceSync` in `worker-handlers.ts`, `POST /api/v1/webhooks/commerce/:platform/:storeId` | Do NOT implement external platform sync. |
| **Legacy Dead Frontend Code in `AdminDashboard.js`** | **Removed (Phase 3)** | ~1,330 lines of unused components (`DashboardHome`, `ExecutiveAnalyticsSuite`, `CustomersPanel`, `demoOrders`, duplicate `AdminLoadingShell`) + orphaned `WorkspaceBar.js` | Removed in Phase 3 while extracting `CategoriesWorkspace.js`, `ProductsWorkspace.js`, `OrdersWorkspace.js`, `InventoryWorkspace.js`, `CourierWorkspace.js`, `VariantInventoryDrawer.js`, `AdminSharedUi.js`, and `orderPrintTemplates.js`. |
| **Legacy Supabase Migration Script** | **Deprecated / Incomplete** | `apps/api/src/db/migrate-from-supabase.ts`, `.env.local` | Incomplete (skips items/categories/customers/finance). Not needed for standalone CommerceOS runtime. |
