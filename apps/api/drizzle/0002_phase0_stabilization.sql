-- Phase 0 Stabilization Migration
-- Adds inventory buckets (incoming, damaged), order optimistic locking,
-- idempotency keys, cancel/archive metadata, per-item reservation/fulfillment
-- tracking, and idempotent return restocking timestamp.

ALTER TABLE inventory_levels
  ADD COLUMN IF NOT EXISTS incoming integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS damaged integer NOT NULL DEFAULT 0;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS cod_confirmation_status text NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS orders_store_idempotency_uniq
  ON orders (store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS qty_reserved integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_fulfilled integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_returned integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_cancelled integer NOT NULL DEFAULT 0;

ALTER TABLE order_returns
  ADD COLUMN IF NOT EXISTS restocked_at timestamptz;
