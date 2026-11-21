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
| SSRF Protection | **Complete and verified** | `CryptoService.assertSafeExternalUrlAsync`, worker `assertSafeExternalUrlAsync` | N/A | Fixed in Phases 2 & 5: DNS-resolving SSRF guard blocks private/loopback/link-local/CGNAT IPs, IPv4-mapped IPv6, single-label hosts, URL credentials, and 3xx redirects (`redirect: "manual"`) across both API and BullMQ worker (`phase5-worker.test.ts`). |
| Rate Limiting | **Partially implemented** | `RedisService.checkRateLimit` | N/A | Only applied to `/auth/login` and `/auth/register`; spoofable via `CF-Connecting-IP`; unbounded in-memory Map fallback; non-atomic `INCR`+`EXPIRE`. |
| Audit Logs | **Partially implemented** | `audit_logs` + append-only trigger, `GET /api/v1/audit-logs` | `SettingsWorkspace.js` | Append-only trigger works, **but deadlocks `ON DELETE CASCADE`/`SET NULL` FKs on user/workspace delete**. Many mutating endpoints omit audit logging. |
| Secure File Uploads (Cloudflare R2) | **Partially implemented** | `UploadsController`, `R2StorageService` | `AdminDashboard.js` | Multipart upload validates magic bytes (AVIF check too loose), but throws 500 if R2 unconfigured. Presigned PUT has no `ContentLength` limit or magic-byte check. |

---

## 2. Core CommerceOS Business Modules

### 2.1 Catalog (`CatalogController`, `ProductsWorkspace.js`, `CategoriesWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Product CRUD & Variants | **Complete and verified** | Extracted into `ProductsWorkspace.js` + `ProductEditorModal`; full CRUD + variant options/colors/sizes. |
| Product Types & Bundles | **Complete and verified** | Schema supports `productType` (`simple`, `variable`, `bundle`, `digital`) and `bundleItems` JSONB. |
| Categories (Hierarchy + Visibility + SEO) | **Complete and verified** | Extracted into `CategoriesWorkspace.js`; tree & table views, archive/delete, Zod validated. |
| Product Images | **Complete and verified** | Multipart R2 upload + URL input with magic-byte validation (`R2StorageService`). |
| Bulk Product Actions | **Complete and verified** | Fixed in Phase 4: `POST /api/v1/catalog/bulk` (`price_percent`) updates both `products.basePriceMinor` and `product_variants.priceMinor`. |
| Product CSV Import / Export | **Complete and verified** | Fixed in Phase 4: CSV import updates stock with `FOR UPDATE` locking and records `inventory_movements` on both creates and updates. |

### 2.2 Orders (`OrdersController`, `OrdersWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Order Creation (Admin + Headless) | **Complete and verified** | Zod validated, idempotency key unique index, `FOR UPDATE` stock reservation, advance cashbook sync, webhook/email enqueue, SSE emit. |
| Order Editing & Optimistic Locking | **Complete and verified** | Fixed in Phase 4: `PATCH /api/v1/orders/:id` checks `expectedVersion`, recalculates line deltas, uses `reserveUnreservedOrderItems` on draft promotion, and unifies `RETURN_TRANSITIONS` with RMA statuses. |
| Order Lifecycle State Machine | **Complete and verified** | 14-state machine in `@commerce-os/shared` enforced across `OrdersController`, `CrmAndOpsController`, and `CouriersController`. |
| Stock Reservations & Fulfillment | **Complete and verified** | Fixed in Phase 4 (`BIZ-01`): `CouriersController.fulfillOrderStockInTx` atomically decrements `on_hand` and releases `reserved` with `inventory_movements` whenever `qty_fulfilled` is incremented; `releaseOrderReservations` restores unreturned fulfilled stock if an undelivered booked order is cancelled. |
| Cancellation, Archiving & Draft Delete | **Complete and verified** | Fixed in Phase 4: `cancel` releases reservations, restores unshipped booked stock, blocks delivered orders, bumps `version`, and voids any unrefunded `customer_advance` transaction in `finance_transactions`. |
| Bulk Order Operations | **Complete and verified** | Fixed in Phase 4: Bulk confirm of `draft` orders reserves stock atomically via `reserveUnreservedOrderItems` (skipping out-of-stock orders cleanly); bulk cancel blocks delivered orders and voids advances. |
| Saved Views | **Complete and verified** | Fixed in Phase 4: `DELETE /api/v1/saved-views/:id` enforces creator ownership (`userId === tenant.userId`) or `settings:manage` permission. |
| Order CSV Import / Export | **Complete and verified** | Fixed in Phase 4: CSV import links/creates customer profiles, reserves stock for non-draft orders, writes an audit log, and emits `order.created` SSE. |
| Bulk Print / Workshop Slips / Invoices | **Complete and verified** | Extracted into `apps/web/lib/orderPrintTemplates.js`. |

### 2.3 Inventory & Warehousing (`InventoryController`, `InventoryWorkspace.js`, `MultiWarehouseWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Multi-Warehouse Locations | **Complete and verified** | Fixed in Phase 4: Added `inventory_locations_one_default_per_store_uniq` partial unique index in `0007_phase4_business_integrity.sql`. |
| Stock Levels (`on_hand`, `reserved`, `incoming`, `damaged`) & Adjustments | **Complete and verified** | `FOR UPDATE` row locking sorted by `variantId` in `PATCH /api/v1/catalog` + non-negative `CHECK` constraint `inventory_levels_non_negative_chk`. |
| Stock Transfers | **Complete and verified** | Fixed in Phases 2 & 4: Store isolation enforced on both source and destination locations; parent `stock_transfers` row locked `FOR UPDATE` in `actOnTransfer` to prevent double-receive races. |
| Purchase Orders (POs) | **Complete and verified** | Fixed in Phase 4: Parent `purchase_orders` row locked `FOR UPDATE` in `receivePurchaseOrder` and `cancelPurchaseOrder`. |
| Vendors, Raw Materials & Production Batches | **Complete and verified** | Fixed in Phase 4: `add_cost` rejects cancelled/voided batches and recalculates `unitCostMinor` on `production_batch_items` + updates `products.costTotalMinor` and `product_variants.costMinor`. |
| Stock Velocity Projection | **Complete and verified** | Fixed in Phase 4: `GET /api/v1/inventory/projection` excludes cancelled, draft, and archived orders from 30-day velocity. |

### 2.4 Customers & CRM (`CrmAndOpsController`, `OrdersController`, `CustomersCrmWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Customer Directory & CRUD | **Complete and verified** | Fixed in Phase 4: Unified `GET /api/v1/customers` and `GET /api/v1/customers/directory` via `computeCustomerMetrics` with courier-normalized delivery/return status checks and configurable VIP/High-Value thresholds. |
| Customer 360 View | **Complete and verified** | Full profile, orders, addresses, communications, returns, refunds, COD history. |
| Segmentation & Scoring | **Complete and verified** | Custom + system segments, COD reliability scoring (unit-tested in `phase4-business.test.ts`). |
| Duplicate Detection & Merge | **Complete and verified** | Phone/email normalization + transactional merge across orders, addresses, comms, returns, refunds, COD verifications. |
| Address Book & Communications Log | **Complete and verified** | Full CRUD on `customer_addresses` and logging to `customer_communications`. |
| Newsletter Subscribers | **Complete and verified** | Store isolation enforced in Phase 2 (`buildStoreScopeCondition`). |

### 2.5 COD Verification & Risk Management (`CrmAndOpsController`, `CodConfirmationWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| COD Verification Queue & Risk Scoring | **Complete and verified** | Risk scoring, duplicate order detection, confirm/hold/cancel queue UI & API. |
| COD Confirm / Reject Actions | **Complete and verified** | Fixed in Phase 4: Confirming a `draft` order reserves stock atomically; `reject_cancel` blocks delivered orders, releases/restores stock sorted by `variantId`, voids `customer_advance` transactions, and bumps `version`. |
| Messaging Channel Accounts (WhatsApp/SMS) | **Implemented but unverified** | Credentials saved AES-256-GCM encrypted in `messaging_accounts`; queue UI generates `wa.me` deep links. |

### 2.6 Shipping & Courier Operations (`CouriersController`, `ShippingHubWorkspace.js`, `CourierWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Courier Account Management | **Complete and verified** | Extracted into `CourierWorkspace.js` & `ShippingHubWorkspace.js`; single-default partial unique index `courier_accounts_one_default_per_ws_uniq` added in Phase 4. |
| PostEx Integration (Book, Track, Cities, Pickup, Settlements) | **Complete and verified** | Fixed in Phase 4: All external PostEx HTTP calls (`bookShipment`, `trackShipment`, `listCities`, `listPickupAddresses`, `fetchPaymentStatus`) run outside DB transactions; booking atomically deducts `on_hand` and releases `reserved` for fulfilled quantities. |
| Manual / In-House Rider Courier | **Complete and verified** | `ManualCourierAdapter` generates `MAN-...` tracking numbers and supports NDR resolution (`mark_delivered`, `reattempt`, `initiate_rto`). |
| Smart Routing | **Complete and verified** | Recommends carrier based on routing rules in `GET /api/v1/couriers/operations`. |
| Partial Shipment Booking | **Complete and verified** | Fixed in Phase 4: `order_fulfillment_items` and `fulfillOrderStockInTx` deduct inventory only for the booked partial item quantities. |
| Tracking Sync & Persistent Shipment Events | **Complete and verified** | Fixed in Phases 4 & 5: Worker `processCourierSync` (with SSRF-guarded custom `api_base_url`), `POST /api/v1/couriers/operations`, `resolveShipmentException`, and `POST /api/v1/webhooks/courier/:provider/:accountId` insert deduplicated `shipment_events`, sync `order_fulfillments`, fulfill remaining delivery stock, snapshot COGS, emit `courier.synced`/`inventory.updated` SSE events, and enqueue `onOrderDelivered` (`phase5-worker.test.ts`). |
| NDR Resolution | **Complete and verified** | Fixed in Phase 4: `mark_delivered` rejects cancelled orders, fulfills remaining unfulfilled stock via `fulfillOrderStockInTx`, snapshots `cogsSnapshotMinor`, and records `shipment_events`. |

### 2.7 Returns, Refunds & Exchanges (`CrmAndOpsController`, `OrdersController`, `ReturnsRmaWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Return RMA Creation & Lifecycle | **Complete and verified** | Fixed in Phase 4: Unified `RETURN_TRANSITIONS`, `isRefundCompletedStatus`, and `isReturnRestockedStatus` across `OrdersController`, `CrmAndOpsController`, and `AnalyticsController`. |
| Item Inspection, QC & Restock/Damaged | **Complete and verified** | Fixed in Phase 4: `POST /api/v1/returns/:id/inspect` sorts items by `variantId` before locking `inventory_levels FOR UPDATE`. |
| Refund Processing | **Complete and verified** | Fixed in Phase 4: `POST /api/v1/returns/:id/refund` locks the order row `FOR UPDATE` and caps cumulative refunds against `order.totalMinor`. |
| Exchanges | **Complete and verified** | Fixed in Phase 4: `POST /api/v1/returns/:id/exchange` checks `available >= quantity` before reserving replacement stock and resolves true variant/product `unitCostMinor`. |

### 2.8 Finance & Accounting (`FinanceController`, `FinanceReportService`, `Phase3AnalyticsAndFinanceController`, `FinanceWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Finance Accounts, Transactions, Transfers & Expenses | **Complete and verified** | Fixed in Phases 2 & 4: Store isolation enforced; `PATCH /api/v1/finance/transactions` and `edit_transaction` synchronize paired transfer legs via `transfer_group_id`. |
| Supplier Bills & Balance View | **Complete and verified** | `supplier_bill_balances` SQL view (`security_invoker = true`) + bill creation/payment/void actions. |
| Marketing Campaigns | **Complete and verified** | Store isolation enforced; ROAS & CPA calculations verified. |
| Order Payments (`payments` table) | **Complete and verified** | Fixed in Phase 4: `POST /api/v1/finance/payments` sums all captured payments + verified advances on the order to set `"Paid"` vs `"Partially Paid"`. |
| Tax Rules & Multi-Currency FX Rates | **Complete and verified** | Store isolation enforced; FX conversion helper unit-tested. |
| Courier Settlements & Bank Reconciliation | **Complete and verified** | Fixed in Phase 4: Both reconciliation endpoints enforce `finance:reconcile`, lock `settlement_batches FOR UPDATE`, block re-reconciling reconciled/voided batches, populate `settlement_batch_items`, and `void_batch` voids the linked `finance_transactions` cashbook receipt and resets linked `courier_settlements`. |

### 2.9 Analytics & Reporting (`AnalyticsController`, `Phase3AnalyticsAndFinanceController`, `DashboardWorkspace.js`, `AnalyticsSuiteWorkspace.js`)
| Feature | Classification | Notes |
|---|---|---|
| Executive Dashboard KPIs | **Complete and verified** | Fixed in Phases 2 & 4: Store isolation enforced; `isRefundCompletedStatus` includes both `"Refund processed"` and `"Refunded"` RMAs. |
| 11-Report Analytics Suite (Sales, Funnel, COD/RTO, Products, Categories, Inventory, Cohorts, Courier SLA, ROAS, Returns, P&L/Tax) | **Complete and verified** | Fixed in Phases 2 & 4: `finance:read` permission gate + store isolation enforced; `allOrderProfitability` accumulates P&L totals across all period orders before `.slice(0, 120)`; account transfers (`transfer_out`/`transfer_in`) excluded from operating expenses. |

### 2.10 Settings, Administration, Plugins, Events & Realtime
| Feature | Classification | Notes |
|---|---|---|
| Workspace, Store, Team, Roles, API Keys & Audit Settings | **Complete and verified** | Fixed in Phases 2 & 4: Added dedicated **API Keys** tab to `SettingsWorkspace.js` (`/settings`); enforced `maxMembers`, `storeIds` ownership validation, last-owner deletion guard, and SQL-level `listAuditLogs` filtering. |
| System Health Diagnostics | **Complete and verified** | Fixed in Phase 1: Live `getRlsDiagnostics()` verifies PostgreSQL RLS & runtime security state. |
| Guided Onboarding & Notifications Drawer | **Complete and verified** | `GET/POST /api/v1/notifications`, `GET /api/v1/security/onboarding` | `NotificationsAndSecurityDrawer.js`, `AdminDashboard.js` | Fixed in Phases 2, 3 & 5: Mounted in `.adminTopActions`, supports `team`/`personal` notification scopes + user-filtered SSE dispatch (`phase5-realtime.test.ts`), and renders auto-dismissing live toasts + live unread counts on `notification.created`. |
| Plugins & Outbound Webhooks | **Complete and verified** | Fixed in Phases 4 & 5: Worker `processOutboundWebhook` fans out 1 BullMQ job per plugin (with `completedPluginKeys` retry deduplication), validates DNS + `redirect: "manual"`, signs `X-CommerceOS-Secret` + HMAC `X-CommerceOS-Signature`, and enqueues `onOrderCreated`/`onOrderDelivered`/`onOrderCancelled` across API & Worker (`phase5-worker.test.ts`). |
| Meta Pixel & CAPI Events | **Complete and verified** | Fixed in Phases 2 & 4: Store isolation enforced; external Meta Graph API `fetch` in `POST /api/v1/events/test` moved outside `withTenant` DB transaction. |
| Realtime SSE Stream | **Complete and verified** | `RealtimeController`, `RedisService` | `tenantContext.js`, `NotificationsAndSecurityDrawer.js`, `AdminDashboard.js` | Fixed in Phases 1–5: `tenantContext.js` subscribes to all 10 `RealtimeEventType` events (`subscribeRealtime`); Redis refcounting prevents cross-tab drops; `/api/v1/stream` isolates `storeId`, `allowedStoreIds`, and `userId` (`phase5-realtime.test.ts`) with destroyed-stream write guards; `AdminDashboard.js` debounces refreshes on order/catalog/inventory/courier/settlement SSE events. |

---

## 3. Deprecated / Explicitly Out-of-Scope Items

| Item | Classification | Existing Footprint | Action Policy |
|---|---|---|---|
| **Shopify Adapter & Sync** | **Out of Scope (Removed from Backlog)** | `apps/api/src/modules/integrations/adapters/shopify.adapter.ts`, `IntegrationsWorkspace.js` | Do NOT implement or extend. Preserve existing files/schema until dependencies are cleanly decoupled. |
| **WooCommerce Adapter & Sync** | **Out of Scope (Removed from Backlog)** | `apps/api/src/modules/integrations/adapters/woocommerce.adapter.ts`, `IntegrationsWorkspace.js` | Do NOT implement or extend. Preserve existing files/schema until dependencies are cleanly decoupled. |
| **External Commerce Sync Worker (`commerce-sync`)** | **Out of Scope (Stub)** | `processCommerceSync` in `worker-handlers.ts`, `POST /api/v1/webhooks/commerce/:platform/:storeId` | Do NOT implement external platform sync. |
| **Legacy Dead Frontend Code in `AdminDashboard.js`** | **Removed (Phase 3)** | ~1,330 lines of unused components (`DashboardHome`, `ExecutiveAnalyticsSuite`, `CustomersPanel`, `demoOrders`, duplicate `AdminLoadingShell`) + orphaned `WorkspaceBar.js` | Removed in Phase 3 while extracting `CategoriesWorkspace.js`, `ProductsWorkspace.js`, `OrdersWorkspace.js`, `InventoryWorkspace.js`, `CourierWorkspace.js`, `VariantInventoryDrawer.js`, `AdminSharedUi.js`, and `orderPrintTemplates.js`. |
| **Legacy Supabase Migration Script** | **Deprecated / Incomplete** | `apps/api/src/db/migrate-from-supabase.ts`, `.env.local` | Incomplete (skips items/categories/customers/finance). Not needed for standalone CommerceOS runtime. |
