# CommerceOS — API & Database Mapping

**Audit Date:** 2026-11-21  
**Verified Totals:** **15 Controllers** | **154 HTTP Endpoints** | **59 Application Tables** (+1 `_commerce_os_migrations` tracking table) | **1 SQL View** | **5 BullMQ Queues**

---

## 1. Database Schema Inventory (59 Tables + 1 View)

### 1.1 Identity & Tenancy (`apps/api/src/db/schema/identity.ts` — 11 tables)
| Table | Origin / Alters | RLS + FORCE RLS | Primary Keys / Notable Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `users` | `0000`, `0005` (+2FA cols) | **NO** *(global)* | `id`, `email` (case-sensitive!) | — |
| `sessions` | `0000` | **NO** *(global)* | `id`, `token_hash` | `user_id -> users` *(missing FKs on `active_workspace_id`, `active_store_id`)* |
| `workspaces` | `0000` | **NO** *(HIGH GAP)* | `id`, `slug` | — |
| `roles` | `0000` | YES | `id`, `(workspace_id, slug)` | `workspace_id -> workspaces` |
| `workspace_members` | `0000` | YES | `id`, `(workspace_id, user_id)` | `workspace_id`, `user_id`, `role_id`, `invited_by` |
| `stores` | `0000` | YES | `id`, `(workspace_id, slug)` | `workspace_id -> workspaces` |
| `store_members` | `0000` | YES | `id`, `(store_id, workspace_member_id)` | `workspace_id`, `store_id`, `workspace_member_id`, `role_override_id` |
| `subscriptions` | `0000` | YES | `id`, `workspace_id` | `workspace_id -> workspaces` |
| `api_keys` | `0000` | YES | `id`, `key_hash` | `workspace_id`, `store_id`, `created_by` |
| `workspace_invitations` | `0003` | YES | `id`, `token_hash` | `workspace_id`, `role_id`, `invited_by` |
| `notifications` | `0005` | YES | `id` | `workspace_id`, `store_id`, `user_id` |

### 1.2 Catalog (`apps/api/src/db/schema/catalog.ts` — 3 tables)
| Table | Origin / Alters | RLS + FORCE RLS | Notable Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `categories` | `0000` | YES | `(store_id, slug)` | `workspace_id`, `store_id` *(missing self-FK on `parent_id`)* |
| `products` | `0000`, `0003` (+type/bundles) | YES | `(store_id, slug)` | `workspace_id`, `store_id`, `primary_category_id -> categories` |
| `product_variants` | `0000`, `0003` (+barcode/dims) | YES | `(store_id, sku)` | `workspace_id`, `store_id`, `product_id -> products` |

### 1.3 Orders, CRM, COD, Returns & Shipping (`apps/api/src/db/schema/orders.ts` — 14 tables)
| Table | Origin / Alters | RLS + FORCE RLS | Notable Uniques / Partial Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `customers` | `0000`, `0004` (+CRM cols) | YES | — | `workspace_id`, `store_id` |
| `customer_addresses` | `0000` | YES | — | `workspace_id`, `customer_id -> customers` |
| `orders` | `0000`, `0002` (+version/idemp/COD) | YES | `(store_id, order_number)`, partial `(store_id, idempotency_key)` | `workspace_id`, `store_id`, `customer_id` *(missing FK on `courier_account_id`)* |
| `order_items` | `0000`, `0002` (+qty split) | YES | — | `workspace_id`, `order_id`, `product_id`, `variant_id` |
| `order_fulfillments` | `0000` | YES | — | `workspace_id`, `order_id` *(missing FK on `courier_account_id`)* |
| `order_fulfillment_items` | `0004` | YES | — | `workspace_id`, `fulfillment_id`, `order_item_id` |
| `order_returns` | `0000`, `0002`, `0004` | YES | *(missing unique on `rma_number`)* | `workspace_id`, `order_id`, `store_id`, `customer_id` *(missing FKs on `exchange_order_id`, `refund_transaction_id`)* |
| `order_return_items` | `0004` | YES | — | `workspace_id`, `return_id` *(missing FKs on `order_item_id`, `product_id`, `variant_id`)* |
| `refunds` | `0004` | YES | — | `workspace_id`, `order_id`, `return_id`, `store_id`, `customer_id`, `created_by` *(missing FKs on `account_id`, `finance_transaction_id`)* |
| `customer_communications` | `0004` | YES | — | `workspace_id`, `store_id`, `customer_id`, `order_id`, `created_by` |
| `customer_segments` | `0004` | YES | `(workspace_id, slug)` | `workspace_id` |
| `cod_verifications` | `0004` | YES | — | `workspace_id`, `store_id`, `order_id`, `customer_id`, `verified_by` *(missing FK on `duplicate_of_order_id`)* |
| `shipment_events` | `0004` | YES | — | `workspace_id`, `order_id`, `fulfillment_id`, `created_by` |
| `saved_views` | `0003` | YES | — | `workspace_id`, `user_id` |

### 1.4 Inventory, Warehousing & Manufacturing (`apps/api/src/db/schema/inventory.ts` — 11 tables)
| Table | Origin / Alters | RLS + FORCE RLS | Notable Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `inventory_locations` | `0000` | YES | `(store_id, code)` | `workspace_id`, `store_id` |
| `inventory_levels` | `0000`, `0002` (+incoming/damaged) | YES | `(variant_id, location_id)` | `workspace_id`, `variant_id`, `location_id` |
| `inventory_movements` | `0000` | YES | — | `workspace_id`, `store_id`, `variant_id`, `location_id`, `actor_id` |
| `vendors` | `0000` | YES | — | `workspace_id` |
| `raw_materials` | `0000` | YES | — | `workspace_id`, `vendor_id` |
| `production_batches` | `0000` | YES | — | `workspace_id`, `store_id`, `created_by` |
| `production_batch_items` | `0000` | YES | — | `workspace_id`, `batch_id`, `product_id`, `variant_id` |
| `stock_transfers` | `0003` | YES | `(workspace_id, transfer_number)` | `workspace_id`, `store_id`, `from_location_id`, `to_location_id`, `created_by` |
| `stock_transfer_items` | `0003` | YES | — | `workspace_id`, `transfer_id`, `variant_id` |
| `purchase_orders` | `0003` | YES | `(workspace_id, po_number)` | `workspace_id`, `store_id`, `vendor_id`, `destination_location_id`, `created_by` |
| `purchase_order_items` | `0003` | YES | — | `workspace_id`, `purchase_order_id`, `variant_id` |

### 1.5 Finance & Accounting (`apps/api/src/db/schema/finance.ts` — 11 tables + 1 view)
| Table / View | Origin / Alters | RLS + FORCE RLS | Notable Uniques / Partial Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `finance_accounts` | `0000` | YES | `(workspace_id, slug)` | `workspace_id` |
| `supplier_bills` | `0000` | YES | — | `workspace_id`, `vendor_id` |
| `finance_transactions` | `0000`, `0001` (partial uniqs) | YES | Partial `(workspace_id, order_id)` advance; partial `(workspace_id, lower(reference))` bank receipt | `workspace_id`, `store_id`, `account_id`, `order_id`, `supplier_bill_id`, `created_by` *(`production_batch_id` is text, not FK)* |
| `marketing_campaigns` | `0000` | YES | — | `workspace_id`, `store_id` |
| `finance_settings` | `0000` | YES | `workspace_id` | `workspace_id` |
| `courier_settlements` | `0000` | YES | `(workspace_id, tracking_number)` | `workspace_id`, `order_id` *(missing FK on `courier_account_id`)* |
| `settlement_batches` | `0000` | YES | — | `workspace_id`, `deposit_account_id` *(missing FK on `courier_account_id`)* |
| `settlement_batch_items` | `0000` | YES | `(batch_id, settlement_id)` | `workspace_id`, `batch_id`, `settlement_id` *(never written by API!)* |
| `payments` | `0005` | YES | — | `workspace_id`, `store_id`, `order_id`, `account_id`, `created_by` *(missing FKs on `customer_id`, `finance_transaction_id`)* |
| `tax_rates` | `0005` | YES | — | `workspace_id`, `store_id` |
| `fx_rates` | `0005` | YES | `(workspace_id, base_currency, quote_currency)` | `workspace_id` |
| **VIEW** `supplier_bill_balances` | `0001` | `security_invoker = true` | — | Aggregates `supplier_bills` + `finance_transactions` |

### 1.6 Integrations, Plugins, Events & Audit (`apps/api/src/db/schema/integrations.ts` — 9 tables)
| Table | Origin / Alters | RLS + FORCE RLS | Notable Uniques | Key Foreign Keys |
|---|---|---|---|---|
| `store_integrations` | `0000` | YES | `(store_id, platform)` | `workspace_id`, `store_id` |
| `external_entity_mappings` | `0000` | YES | `(store_id, platform, entity_type, external_id)` | `workspace_id`, `store_id` |
| `courier_accounts` | `0000` | YES | — | `workspace_id`, `store_id` |
| `installed_plugins` | `0000` | YES | `(workspace_id, plugin_key)` | `workspace_id` |
| `webhook_deliveries` | `0000` | YES | — | `workspace_id` |
| `pixel_events` | `0000` | YES | — | `workspace_id`, `store_id` |
| `newsletter_subscribers` | `0000` | YES | `(workspace_id, email)` *(case-sensitive)* | `workspace_id`, `store_id` |
| `audit_logs` | `0000`, `0001` (immutable trigger) | YES | — | `workspace_id` (`CASCADE`), `actor_id` (`SET NULL`) *(deadlocks with immutable trigger!)* |
| `messaging_accounts` | `0004` | YES | — | `workspace_id`, `store_id` |

---

## 2. Complete Endpoint-to-Database Mapping (154 Endpoints across 15 Controllers)

### 2.1 `AuthController` (`/api/v1/auth` — 7 endpoints)
| Method | Route | Auth / Perm | Scope | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|---|
| POST | `/api/v1/auth/register` | Public | Platform | `users` | `users`, `workspaces`, `roles`, `workspace_members`, `subscriptions`, `stores`, `inventory_locations`, `finance_accounts`, `finance_settings`, `sessions` | Audit `workspace.registered` |
| POST | `/api/v1/auth/login` | Public | Platform | `users`, `workspace_members`, `roles`, `workspaces`, `stores` | `sessions`, `users` | None *(2FA skipped!)* |
| POST | `/api/v1/auth/logout` | Public | Platform | — | `sessions` | None |
| GET | `/api/v1/auth/me` | Auth | Platform | `workspace_members`, `workspaces`, `roles`, `stores` | — | None |
| POST | `/api/v1/auth/switch-context` | Auth (session) | Platform | `workspace_members` | `sessions` | None |
| GET | `/api/v1/auth/invitations/:token` | Public | Platform | `workspace_invitations`, `workspaces`, `roles`, `users` | — | None |
| POST | `/api/v1/auth/accept-invite` | Public | Platform | `workspace_invitations`, `users`, `roles`, `workspace_members` | `users`, `roles`, `workspace_members`, `store_members`, `workspace_invitations`, `sessions` | Audit `team.invite_accepted` *(ATO flaw!)* |

### 2.2 `HealthController` (`/api/v1` — 2 endpoints)
| Method | Route | Auth / Perm | Scope | Backing Checks |
|---|---|---|---|---|
| GET | `/api/v1/health` | Public | Raw `SELECT 1` | PostgreSQL liveness |
| GET | `/api/v1/system-health` | `settings:read` | Raw + Redis + R2 + BullMQ | PG, Redis, R2 `HeadBucket`, BullMQ counts (+ hardcoded `securityAudit`) |

### 2.3 `WorkspacesController` (`/api/v1` — 23 endpoints)
| Method | Route | Auth / Perm | Scope | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|---|
| POST | `/api/v1/workspaces` | Auth *(no perm)* | Platform | — | `workspaces`, `roles`, `workspace_members`, `subscriptions`, `stores`, `inventory_locations`, `finance_accounts`, `finance_settings` | None |
| PATCH | `/api/v1/workspaces/current` | `settings:manage` | Platform | `workspaces` | `workspaces` | None |
| GET | `/api/v1/stores` | Auth | Tenant | `stores` | — | None |
| POST | `/api/v1/stores` | `stores:manage` | Tenant | `subscriptions`, `stores` | `stores`, `inventory_locations` | Audit `store.created` |
| PATCH | `/api/v1/stores/:storeId` | `stores:manage` | Tenant | `stores` | `stores` | Audit `store.updated` |
| GET | `/api/v1/settings` | `settings:read` | Tenant | `stores` | — | None |
| PATCH | `/api/v1/settings` | `settings:manage` | Tenant | `stores` | `stores` | None |
| GET | `/api/v1/team` | `team:read` | Platform | `workspace_members`, `users`, `roles`, `store_members` | — | None |
| GET | `/api/v1/team/roles` | `team:read` | Tenant | `roles` | — | None |
| POST | `/api/v1/team/roles` | `team:manage` | Tenant | — | `roles` | Audit `role.created` |
| PATCH | `/api/v1/team/roles/:roleId` | `team:manage` | Tenant | `roles` | `roles` | None |
| DELETE | `/api/v1/team/roles/:roleId` | `team:manage` | Tenant | `roles`, `workspace_members` | `roles` | None |
| GET | `/api/v1/team/invitations` | `team:read` | Tenant | `workspace_invitations`, `roles` | — | None |
| POST | `/api/v1/team/invitations` | `team:manage` | Platform | `roles` | `workspace_invitations` | Queue `notifications`, Audit `team.invited` |
| DELETE | `/api/v1/team/invitations/:id` | `team:manage` | Tenant | — | `workspace_invitations` | None |
| POST | `/api/v1/team` | `team:manage` | Platform | `users`, `workspace_members`, `roles` | `users`, `roles`, `workspace_members`, `store_members` | Audit `team.member_added` |
| PATCH | `/api/v1/team/:memberId` | `team:manage` | Platform | `workspace_members`, `roles`, `users` | `workspace_members`, `sessions`, `roles`, `store_members`, `users` | Audit `team.member_updated` |
| DELETE | `/api/v1/team/:memberId` | `team:manage` | Platform | `workspace_members` | `workspace_members`, `sessions` | Audit `team.member_removed` |
| GET | `/api/v1/api-keys` | `integrations:read` | Tenant | `api_keys` | — | None |
| POST | `/api/v1/api-keys` | `integrations:manage` | Tenant | — | `api_keys` | None |
| DELETE | `/api/v1/api-keys/:id` | `integrations:manage` | Tenant | — | `api_keys` | None |
| GET | `/api/v1/audit-logs` | `audit:read` | Platform | `audit_logs`, `users` | — | None |
| GET | `/api/v1/search` | Auth *(no perm!)* | Tenant | `orders`, `products`, `product_variants`, `customers` | — | None |

### 2.4 `CatalogController` (`/api/v1` — 14 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|
| GET | `/api/v1/catalog` | `products:read` | `products`, `product_variants`, `inventory_levels`, `inventory_movements` | — | None |
| POST / PUT | `/api/v1/catalog` *(2 routes)* | `products:write` | `stores`, `inventory_locations` | `products`, `product_variants`, `inventory_levels`, `inventory_movements` | Audit `product.created`, SSE `catalog.updated` |
| PATCH | `/api/v1/catalog` | Manual `inventory:adjust` or `products:write` | `products`, `product_variants`, `inventory_levels`, `inventory_locations` | `products`, `product_variants`, `inventory_levels`, `inventory_movements` | Audit, SSE `inventory.updated` / `catalog.updated` |
| DELETE | `/api/v1/catalog` | `products:delete` | `products`, `order_items` | `products` | None |
| POST | `/api/v1/catalog/:id/duplicate` | `products:write` | `products`, `product_variants`, `inventory_locations` | `products`, `product_variants`, `inventory_levels` | Audit `product.duplicated` |
| POST | `/api/v1/catalog/bulk` | `products:write` | `products` | `products` | Audit `product.bulk_*` |
| POST | `/api/v1/catalog/import` | `products:write` | `stores`, `inventory_locations`, `product_variants` | `products`, `product_variants`, `inventory_levels` | Audit `product.csv_imported` |
| GET | `/api/v1/categories` | `categories:read` | `categories` | — | None |
| POST / PUT / PATCH | `/api/v1/categories` *(3 routes)* | `categories:write` | `stores`, `categories` | `categories` | None |
| DELETE | `/api/v1/categories` & `/api/v1/categories/:id` *(2 routes)* | `categories:write` | `categories` | `categories` | None |

### 2.5 `OrdersController` (`/api/v1` — 22 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|
| GET / POST | `/api/v1/dashboard/metrics` *(2 routes)* | `dashboard:read` | `orders`, `products`, `inventory_levels`, `customers` | — | None |
| GET | `/api/v1/orders` | `orders:read` | `orders`, `order_items`, `order_returns` | — | None |
| GET | `/api/v1/orders/:id` | `orders:read` | `orders`, `order_items`, `order_returns`, `order_fulfillments`, `audit_logs`, `users` | — | None |
| POST | `/api/v1/orders` & `/api/v1/storefront/orders` *(2 routes)* | `orders:write` | `stores`, `products`, `product_variants`, `inventory_locations`, `inventory_levels`, `finance_accounts` | `orders`, `customers`, `order_items`, `inventory_levels`, `inventory_movements`, `finance_transactions` | Queues `outboundWebhooks`, `notifications`; SSE `order.created`; Audit `order.created` |
| PATCH | `/api/v1/orders/:id` | `orders:write` (+ manual `orders:refund`) | `orders`, `order_items`, `products`, `product_variants`, `inventory_locations`, `inventory_levels`, `finance_accounts` | `orders`, `order_items`, `inventory_levels`, `inventory_movements`, `finance_transactions`, `order_returns` | SSE `order.updated`; Audit `order.updated` |
| POST | `/api/v1/orders/:id/cancel` | `orders:write` | `orders`, `order_items`, `inventory_locations`, `inventory_levels` | `orders`, `order_items`, `inventory_levels`, `inventory_movements` | SSE `order.updated`; Audit `order.cancelled` |
| POST | `/api/v1/orders/:id/archive` | `orders:write` | `orders` | `orders` | Audit `order.archived` |
| DELETE | `/api/v1/orders/:id` | `orders:delete` | `orders`, `order_items`, `inventory_locations`, `inventory_levels` | `orders`, `order_items`, `inventory_levels`, `inventory_movements` | Audit `order.draft_deleted` |
| POST | `/api/v1/orders/export` | `orders:export` | `orders` | — | None |
| POST | `/api/v1/orders/:id/duplicate` | `orders:write` | `orders`, `order_items` | `orders`, `order_items` | Audit `order.duplicated` |
| POST | `/api/v1/orders/bulk` | `orders:write` | `orders`, `order_items`, `inventory_locations`, `inventory_levels` | `orders`, `order_items`, `inventory_levels`, `inventory_movements` | Audit `order.bulk_*` |
| POST | `/api/v1/orders/import` | `orders:write` | `stores`, `product_variants` | `orders`, `order_items` | None |
| GET / POST / DELETE | `/api/v1/saved-views` & `/:id` *(3 routes)* | Auth | `saved_views` | `saved_views` | None |
| GET / POST / PATCH | `/api/v1/customers` & `/:id` *(3 routes)* | `customers:read` / `customers:write` | `customers`, `orders`, `stores` | `customers` | Audit `customer.created`/`updated` |
| GET / DELETE | `/api/v1/subscribers` & `/:id` *(2 routes)* | `customers:read` / `customers:write` | `newsletter_subscribers` | `newsletter_subscribers` | None |

### 2.6 `CrmAndOpsController` (`/api/v1` — 22 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Audit |
|---|---|---|---|---|---|
| GET | `/api/v1/customers/directory` | `customers:read` | `customers`, `orders`, `customer_segments` | — | None |
| GET / POST / DELETE | `/api/v1/customers/segments` & `/:segId` *(3 routes)* | `customers:read` / `customers:write` | `customers`, `orders`, `customer_segments` | `customer_segments` | Audit (create only) |
| GET | `/api/v1/customers/duplicates` | `customers:read` | `customers` | — | None |
| POST | `/api/v1/customers/merge` | `customers:write` | `customers` | `customers`, `orders`, `customer_addresses`, `customer_communications`, `order_returns`, `refunds`, `cod_verifications` | Audit `customer.merged` |
| GET | `/api/v1/customers/360/:id` | `customers:read` | `customers`, `customer_addresses`, `orders`, `customer_communications`, `order_items`, `order_returns`, `refunds`, `cod_verifications` | — | None |
| DELETE | `/api/v1/customers/:id` | `customers:write` | `customers` | `orders`, `customers` | Audit `customer.deleted` |
| POST / PATCH / DELETE | `/api/v1/customers/:id/addresses` & `/:addrId` *(3 routes)* | `customers:write` | `customers`, `customer_addresses` | `customer_addresses` | None |
| POST | `/api/v1/customers/:id/communications` | `customers:write` | `customers` | `customer_communications`, `customers` | None |
| GET | `/api/v1/cod/queue` | `orders:read` | `orders`, `customers`, `cod_verifications`, `order_items` | — | None |
| POST | `/api/v1/cod/:orderId/action` | `orders:write` | `orders`, `order_items`, `inventory_locations`, `inventory_levels` | `orders`, `cod_verifications`, `inventory_levels`, `inventory_movements`, `customer_communications`, `customers` | Audit `cod.action_recorded` |
| GET / POST / DELETE | `/api/v1/cod/messaging-accounts` & `/:id` *(3 routes)* | `orders:read` / `settings:manage` | `messaging_accounts` | `messaging_accounts` | Audit (create only) |
| GET / POST | `/api/v1/returns` *(2 routes)* | `orders:read` / `orders:write` | `orders`, `order_items`, `order_returns`, `order_return_items`, `refunds`, `finance_accounts` | `order_returns`, `order_return_items`, `customer_communications` | Audit `return.created` |
| POST | `/api/v1/returns/:id/inspect` | `inventory:adjust` | `order_returns`, `orders`, `order_return_items`, `inventory_locations`, `order_items` | `inventory_levels`, `inventory_movements`, `order_items`, `order_return_items`, `order_returns`, `orders` | Audit `return.inspected` |
| POST | `/api/v1/returns/:id/refund` | `orders:refund` | `order_returns`, `orders`, `finance_accounts` | `finance_transactions`, `refunds`, `order_returns`, `orders` | Audit `return.refunded` |
| POST | `/api/v1/returns/:id/exchange` | `orders:write` | `order_returns`, `orders`, `order_return_items`, `inventory_locations` | `orders`, `order_items`, `inventory_levels`, `inventory_movements`, `order_returns` | Audit `return.exchange_created` |

### 2.7 `InventoryController` (`/api/v1/inventory` — 17 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Audit |
|---|---|---|---|---|---|
| GET | `/api/v1/inventory/projection` | `inventory:read` | `orders`, `order_items`, `products`, `product_variants`, `inventory_levels` | — | None |
| GET / PUT | `/api/v1/inventory/resources` *(2 routes)* | `inventory:read` / `inventory:adjust` | `vendors`, `raw_materials` | `vendors`, `raw_materials` | None |
| GET / POST | `/api/v1/inventory/production-batches` *(2 routes)* | `inventory:read` / `inventory:batches` | `production_batches`, `production_batch_items`, `stores`, `inventory_locations`, `product_variants`, `products`, `inventory_levels` | `production_batches`, `production_batch_items`, `inventory_levels`, `inventory_movements` | None |
| GET / POST / PATCH / DELETE | `/api/v1/inventory/locations` & `/:id` *(4 routes)* | `inventory:read` / `inventory:adjust` | `inventory_locations`, `inventory_levels`, `stores` | `inventory_locations` | None |
| GET | `/api/v1/inventory/movements` | `inventory:read` | `inventory_movements`, `inventory_locations`, `product_variants`, `products` | — | None |
| GET / POST | `/api/v1/inventory/transfers` *(2 routes)* | `inventory:read` / `inventory:adjust` | `stock_transfers`, `inventory_locations`, `stock_transfer_items`, `product_variants`, `products`, `inventory_levels` | `stock_transfers`, `stock_transfer_items`, `inventory_levels`, `inventory_movements` | Audit (create only) |
| POST | `/api/v1/inventory/transfers/:id/action` | `inventory:adjust` | `stock_transfers`, `stock_transfer_items`, `product_variants`, `inventory_levels` | `stock_transfers`, `inventory_levels`, `inventory_movements` | None |
| GET / POST | `/api/v1/inventory/purchase-orders` *(2 routes)* | `inventory:read` / `inventory:adjust` | `purchase_orders`, `purchase_order_items`, `inventory_locations`, `vendors`, `product_variants`, `products`, `stores` | `purchase_orders`, `purchase_order_items`, `inventory_levels` | Audit (create only) |
| POST | `/api/v1/inventory/purchase-orders/:id/receive` & `/cancel` *(2 routes)* | `inventory:adjust` | `purchase_orders`, `purchase_order_items`, `product_variants`, `inventory_levels` | `purchase_orders`, `purchase_order_items`, `inventory_levels`, `inventory_movements` | None |

### 2.8 `CouriersController` (`/api/v1` — 12 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|
| GET / POST / PATCH / PATCH `:id` | `/api/v1/couriers` *(4 routes)* | `couriers:read` / `couriers:write` | `courier_accounts` | `courier_accounts` | Audit `courier_account.saved` |
| GET / POST | `/api/v1/couriers/operations` *(2 routes)* | `couriers:read` / `couriers:book` | `courier_accounts`, `orders`, `order_fulfillments`, `shipment_events`, `order_items` | `orders`, `order_fulfillments` | None |
| POST | `/api/v1/couriers/shipments/:orderId/resolve` | `couriers:book` | `orders`, `order_fulfillments` | `orders`, `order_fulfillments`, `shipment_events` | Audit `shipment.resolved` |
| POST | `/api/v1/couriers/sync` | `couriers:book` | (delegates or enqueues) | (via sync) | Queue `courierSync` |
| POST | `/api/v1/couriers/book/:orderId` | `couriers:book` | `orders`, `courier_accounts`, `order_items` | `order_fulfillments`, `order_fulfillment_items`, `order_items`, `shipment_events`, `orders` | Audit `order.courier_booked` *(inventory bug!)* |
| GET | `/api/v1/couriers/:provider/cities` & `/pickup-addresses` *(2 routes)* | `couriers:read` | `courier_accounts` | — | External PostEx API |
| POST | `/api/v1/webhooks/courier/:provider/:accountId` | Public (HMAC-SHA256) | `courier_accounts` | `orders` | None *(missing `shipment_events` & SSE!)* |

### 2.9 `FinanceController` (`/api/v1/finance` — 6 endpoints)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Audit |
|---|---|---|---|---|---|
| GET | `/api/v1/finance/overview` | `finance:read` | `finance_accounts`, `finance_transactions`, `supplier_bills`, `marketing_campaigns`, `finance_settings`, `orders`, `order_items`, `courier_settlements`, `products`, `product_variants`, `inventory_levels` | — | None |
| GET | `/api/v1/finance/transactions` | `finance:read` | `finance_transactions` | — | None |
| POST | `/api/v1/finance/actions` | `finance:write` | `finance_accounts`, `finance_transactions`, `supplier_bills`, `marketing_campaigns`, `finance_settings`, `orders`, `order_items`, `products` | Same (14 multiplexed actions) | Audit (3/14 actions) |
| PATCH | `/api/v1/finance/transactions` | `finance:write` | — | `finance_transactions` | Audit `finance.transaction_voided` |
| GET | `/api/v1/finance/settlements` | `finance:read` | `courier_settlements`, `settlement_batches`, `settlement_batch_items` | — | None |
| POST | `/api/v1/finance/settlements/reconcile` | `finance:reconcile` | `courier_accounts`, `orders`, `courier_settlements`, `settlement_batches`, `finance_accounts` | `courier_settlements`, `settlement_batches`, `finance_transactions` | None |

### 2.10 `AnalyticsController` (1) & `Phase3AnalyticsAndFinanceController` (15)
| Method | Route | Auth / Perm | Tables Read | Tables Written | Async / Audit |
|---|---|---|---|---|---|
| GET | `/api/v1/analytics/overview` | `dashboard:read` (+ `finance:read` check) | `orders`, `products`, `product_variants`, `inventory_levels`, `customers`, `pixel_events`, `stores`, `order_returns`, `order_items`, `finance_accounts`, `finance_transactions` | — | None |
| GET | `/api/v1/analytics/reports` | `dashboard:read` *(missing `finance:read`!)* | 18 tables (`orders`, `products`, `product_variants`, `inventory_levels`, `customers`, `categories`, `order_returns`, `order_return_items`, `refunds`, `marketing_campaigns`, `finance_transactions`, `fx_rates`, `tax_rates`, `courier_settlements`, `courier_accounts`, `pixel_events`, `finance_settings`, `order_items`) | — | None |
| GET | `/api/v1/finance/completeness` | `finance:read` | `payments`, `tax_rates`, `fx_rates`, `settlement_batches`, `courier_settlements`, `finance_accounts`, `orders` | — | None |
| POST | `/api/v1/finance/payments` | `finance:write` | `orders`, `finance_accounts` | `finance_transactions`, `payments`, `orders` | Audit `finance.payment_recorded` |
| POST / DELETE | `/api/v1/finance/tax-rates` & `/:id` *(2 routes)* | `finance:write` | — | `tax_rates` | None |
| POST | `/api/v1/finance/fx-rates` | `finance:write` | `fx_rates` | `fx_rates` | None |
| POST | `/api/v1/finance/reconcile-batch/:batchId` | `finance:write` | `settlement_batches`, `finance_accounts` | `settlement_batches`, `finance_transactions` | None |
| GET / POST / POST `read` | `/api/v1/notifications` *(3 routes)* | `dashboard:read` | `notifications`, `orders`, `inventory_levels`, `supplier_bills` | `notifications` | SSE `notification.created` |
| GET | `/api/v1/security/onboarding` | `dashboard:read` | `users`, `stores`, `inventory_locations`, `products`, `courier_accounts`, `finance_accounts`, `orders` | — | None |
| POST | `/api/v1/security/change-password` | `dashboard:read` | `users` | `users` | Audit `auth.password_changed` |
| POST | `/api/v1/security/2fa/setup`, `/enable`, `/disable` *(3 routes)* | `dashboard:read` | `users` | `users` | Audit `auth.2fa_enabled`/`disabled` |

### 2.11 Remaining Controllers: `Integrations` (6), `PluginsAndEvents` (4), `Realtime` (1), `Uploads` (2)
| Controller | Method | Route | Auth / Perm | Tables Read / Written | Queues / SSE / Notes |
|---|---|---|---|---|---|
| `Integrations` | GET | `/api/v1/integrations/platforms` | `integrations:read` | In-memory registry | Out-of-scope adapters listed |
| `Integrations` | GET / POST `connect` / POST `:id/sync` / DELETE `:id` | `/api/v1/integrations*` *(4 routes)* | `integrations:read` / `manage` | `store_integrations`, `stores` | Queue `commerceSync` (stub); Audit on connect |
| `Integrations` | POST | `/api/v1/webhooks/commerce/:platform/:storeId` | Public (HMAC) | `store_integrations` | Queue `commerceSync` (direct `.add()` throws if Redis down) |
| `PluginsAndEvents` | GET / POST | `/api/v1/plugins` *(2 routes)* | `plugins:read` / `manage` | `installed_plugins`, `webhook_deliveries` | Queue `outboundWebhooks` |
| `PluginsAndEvents` | GET / POST `test` | `/api/v1/events*` *(2 routes)* | `events:read` / `write` | `pixel_events`, `stores` | Meta CAPI external HTTP inside tx |
| `Realtime` | GET | `/api/v1/stream` | Auth | — | Redis Pub/Sub SSE stream |
| `Uploads` | POST | `/api/v1/uploads/presign`, `/images` *(2 routes)* | `products:write` | — | Cloudflare R2 S3 |

---

## 3. Unused / Orphaned Database Tables & Columns
- `settlement_batch_items` — Read in `GET /api/v1/finance/settlements`, **never inserted/updated anywhere**.
- `external_entity_mappings` — Defined in schema/migrations, **never read or written anywhere** (part of out-of-scope external platform sync).
- `messaging_accounts` — Stored and listed, **never consumed by any outbound SMS/WhatsApp sender**.
- `users.two_factor_enabled` & `users.totp_secret_encrypted` — Written by `/security/2fa/*`, **never read by `/auth/login`**.
