import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { CryptoService } from "../../common/crypto.service";
import { ShopifyAdapter } from "./adapters/shopify.adapter";
import { WooCommerceAdapter } from "./adapters/woocommerce.adapter";
import { NativeDirectStoreAdapter } from "./adapters/native.adapter";
import { CustomHeadlessAdapter } from "./adapters/custom-headless.adapter";
import { CommerceAdapterRegistry } from "./commerce-adapter.registry";

test("CommerceAdapterRegistry resolves all 4 platform adapters and verifies webhooks", () => {
  const crypto = new CryptoService();
  const shopify = new ShopifyAdapter(crypto);
  const woo = new WooCommerceAdapter(crypto);
  const native = new NativeDirectStoreAdapter();
  const custom = new CustomHeadlessAdapter(crypto);
  const registry = new CommerceAdapterRegistry(native, shopify, woo, custom);

  assert.equal(registry.listSupported().length, 4);
  assert.equal(registry.get("shopify").displayName, "Shopify");
  assert.equal(registry.get("woocommerce").displayName, "WooCommerce");
  assert.equal(registry.get("native").displayName, "Native Direct Store");

  const payload = { id: 98765, name: "#1001" };
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const secret = "shpss_test_secret";
  const sig = createHmac("sha256", secret).update(raw).digest("base64");

  assert.equal(
    shopify.verifyWebhookSignature(raw, { "x-shopify-hmac-sha256": sig }, secret),
    true,
  );
  const parsed = shopify.parseWebhookEvent(
    { "x-shopify-topic": "orders/create", "x-shopify-webhook-id": "wh_1" },
    payload,
  );
  assert.equal(parsed.topic, "order.created");
  assert.equal(parsed.idempotencyKey, "wh_1");
});
