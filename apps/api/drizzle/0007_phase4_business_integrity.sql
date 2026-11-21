-- =============================================================================
-- CommerceOS Phase 4 — Business Integrity Constraints, Partial Uniques & Indexes
-- Migration: 0007_phase4_business_integrity.sql
-- =============================================================================

-- 1. Normalize any pre-existing negative values or duplicate defaults before adding constraints
UPDATE inventory_levels
SET
  on_hand = GREATEST(0, on_hand),
  reserved = GREATEST(0, reserved),
  incoming = GREATEST(0, incoming),
  damaged = GREATEST(0, damaged)
WHERE on_hand < 0 OR reserved < 0 OR incoming < 0 OR damaged < 0;

UPDATE orders
SET
  subtotal_minor = GREATEST(0, subtotal_minor),
  shipping_minor = GREATEST(0, shipping_minor),
  discount_minor = GREATEST(0, discount_minor),
  tax_minor = GREATEST(0, tax_minor),
  total_minor = GREATEST(0, total_minor),
  advance_paid_minor = GREATEST(0, advance_paid_minor),
  cod_due_minor = GREATEST(0, cod_due_minor)
WHERE subtotal_minor < 0
   OR shipping_minor < 0
   OR discount_minor < 0
   OR tax_minor < 0
   OR total_minor < 0
   OR advance_paid_minor < 0
   OR cod_due_minor < 0;

UPDATE order_items
SET
  quantity = GREATEST(1, quantity),
  qty_reserved = GREATEST(0, qty_reserved),
  qty_fulfilled = GREATEST(0, qty_fulfilled),
  qty_returned = GREATEST(0, qty_returned),
  qty_cancelled = GREATEST(0, qty_cancelled),
  unit_price_minor = GREATEST(0, unit_price_minor),
  unit_cost_minor = GREATEST(0, unit_cost_minor),
  line_total_minor = GREATEST(0, line_total_minor)
WHERE quantity < 1
   OR qty_reserved < 0
   OR qty_fulfilled < 0
   OR qty_returned < 0
   OR qty_cancelled < 0
   OR unit_price_minor < 0
   OR unit_cost_minor < 0
   OR line_total_minor < 0;

UPDATE finance_transactions SET amount_minor = GREATEST(0, amount_minor) WHERE amount_minor < 0;
UPDATE payments SET amount_minor = GREATEST(0, amount_minor) WHERE amount_minor < 0;
UPDATE refunds SET amount_minor = GREATEST(0, amount_minor) WHERE amount_minor < 0;

-- Keep at most one default warehouse per store
WITH ranked_locs AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY updated_at DESC, created_at DESC, id DESC) AS rn
  FROM inventory_locations
  WHERE is_default = true
)
UPDATE inventory_locations
SET is_default = false
WHERE id IN (SELECT id FROM ranked_locs WHERE rn > 1);

-- Keep at most one default courier account per workspace
WITH ranked_couriers AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY updated_at DESC, created_at DESC, id DESC) AS rn
  FROM courier_accounts
  WHERE is_default = true
)
UPDATE courier_accounts
SET is_default = false
WHERE id IN (SELECT id FROM ranked_couriers WHERE rn > 1);

-- 2. Add non-negative CHECK constraints idempotently
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_levels_non_negative_chk') THEN
    ALTER TABLE inventory_levels
      ADD CONSTRAINT inventory_levels_non_negative_chk
      CHECK (on_hand >= 0 AND reserved >= 0 AND incoming >= 0 AND damaged >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_amounts_non_negative_chk') THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_amounts_non_negative_chk
      CHECK (
        subtotal_minor >= 0 AND
        shipping_minor >= 0 AND
        discount_minor >= 0 AND
        tax_minor >= 0 AND
        total_minor >= 0 AND
        advance_paid_minor >= 0 AND
        cod_due_minor >= 0
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_items_quantities_non_negative_chk') THEN
    ALTER TABLE order_items
      ADD CONSTRAINT order_items_quantities_non_negative_chk
      CHECK (
        quantity >= 1 AND
        qty_reserved >= 0 AND
        qty_fulfilled >= 0 AND
        qty_returned >= 0 AND
        qty_cancelled >= 0 AND
        unit_price_minor >= 0 AND
        unit_cost_minor >= 0 AND
        line_total_minor >= 0
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_transactions_amount_non_negative_chk') THEN
    ALTER TABLE finance_transactions
      ADD CONSTRAINT finance_transactions_amount_non_negative_chk
      CHECK (amount_minor >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_amount_non_negative_chk') THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_amount_non_negative_chk
      CHECK (amount_minor >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'refunds_amount_non_negative_chk') THEN
    ALTER TABLE refunds
      ADD CONSTRAINT refunds_amount_non_negative_chk
      CHECK (amount_minor >= 0);
  END IF;
END $$;

-- 3. Partial unique indexes for single default warehouse per store & single default courier per workspace
CREATE UNIQUE INDEX IF NOT EXISTS inventory_locations_one_default_per_store_uniq
  ON inventory_locations (store_id)
  WHERE is_default = true;

CREATE UNIQUE INDEX IF NOT EXISTS courier_accounts_one_default_per_ws_uniq
  ON courier_accounts (workspace_id)
  WHERE is_default = true;

-- 4. Case-insensitive email lookup index
CREATE INDEX IF NOT EXISTS users_email_lower_idx
  ON users (LOWER(email));

-- 5. Missing workspace_id & foreign-key indexes for RLS evaluation and join performance
CREATE INDEX IF NOT EXISTS customer_addresses_ws_idx ON customer_addresses (workspace_id);
CREATE INDEX IF NOT EXISTS order_items_ws_idx ON order_items (workspace_id);
CREATE INDEX IF NOT EXISTS order_items_product_idx ON order_items (product_id);
CREATE INDEX IF NOT EXISTS order_items_variant_idx ON order_items (variant_id);
CREATE INDEX IF NOT EXISTS order_fulfillments_ws_idx ON order_fulfillments (workspace_id);
CREATE INDEX IF NOT EXISTS order_fulfillment_items_ws_idx ON order_fulfillment_items (workspace_id);
CREATE INDEX IF NOT EXISTS order_return_items_ws_idx ON order_return_items (workspace_id);
CREATE INDEX IF NOT EXISTS shipment_events_ws_idx ON shipment_events (workspace_id);
CREATE INDEX IF NOT EXISTS production_batch_items_ws_idx ON production_batch_items (workspace_id);
CREATE INDEX IF NOT EXISTS stock_transfer_items_ws_idx ON stock_transfer_items (workspace_id);
CREATE INDEX IF NOT EXISTS purchase_order_items_ws_idx ON purchase_order_items (workspace_id);
CREATE INDEX IF NOT EXISTS settlement_batch_items_ws_idx ON settlement_batch_items (workspace_id);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id);
CREATE INDEX IF NOT EXISTS orders_ws_status_idx ON orders (workspace_id, order_status);
CREATE INDEX IF NOT EXISTS finance_txn_order_idx ON finance_transactions (order_id);
CREATE INDEX IF NOT EXISTS finance_txn_transfer_group_idx ON finance_transactions (workspace_id, transfer_group_id);
