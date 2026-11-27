import "reflect-metadata";
import { createHmac } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { PATH_METADATA } from "@nestjs/common/constants";
import {
  normalizePhoneLast10,
  parseCodReplyIntent,
  renderMessageTemplate,
  verifyMetaHubSignature,
} from "./modules/messaging/messaging.service";
import { MessagingController } from "./modules/messaging/messaging.controller";
import { IS_PUBLIC_ROUTE_KEY, PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";

test("Phase 10 / Template renderer, phone normalizer & COD reply intent parser", () => {
  const rendered = renderMessageTemplate("Hi {{customer_name}}, order #{{order_number}} ({{total}}) at {{store_name}}", {
    customer_name: "Sara",
    order_number: "ORD-991",
    total: "PKR 4,500",
    store_name: "Aura Studio",
  });
  assert.equal(rendered, "Hi Sara, order #ORD-991 (PKR 4,500) at Aura Studio");

  assert.equal(parseCodReplyIntent("1"), "confirm");
  assert.equal(parseCodReplyIntent("YES!"), "confirm");
  assert.equal(parseCodReplyIntent("haan"), "confirm");
  assert.equal(parseCodReplyIntent("cod_confirm:ORD-991"), "confirm");
  assert.equal(parseCodReplyIntent("2"), "cancel");
  assert.equal(parseCodReplyIntent("Cancel"), "cancel");
  assert.equal(parseCodReplyIntent("nahi"), "cancel");
  assert.equal(parseCodReplyIntent("cod_cancel:ORD-991"), "cancel");
  assert.equal(parseCodReplyIntent("What is the fabric?"), "unknown");

  assert.equal(normalizePhoneLast10("+92-300-1234567"), "3001234567");
  assert.equal(normalizePhoneLast10("0300 1234567"), "3001234567");
});

test("Phase 10 / Meta X-Hub-Signature-256 HMAC verification accepts valid signatures and rejects tampered payloads", () => {
  const secret = "meta_app_secret_test_10";
  const payload = JSON.stringify({ object: "whatsapp_business_account" });
  const sig = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;

  assert.equal(verifyMetaHubSignature(payload, sig, secret), true);
  assert.equal(verifyMetaHubSignature(`${payload}x`, sig, secret), false);
  assert.equal(verifyMetaHubSignature(payload, "sha256=deadbeef", secret), false);
});

test("Phase 10 / MessagingController routes, PublicRoute webhooks & RBAC permissions", () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, MessagingController), "api/v1");
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, MessagingController.prototype.verifyWhatsAppWebhook),
    true,
  );
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, MessagingController.prototype.handleInboundCodWebhook),
    true,
  );
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_METADATA_KEY, MessagingController.prototype.saveAccount),
    ["settings:manage"],
  );
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_METADATA_KEY, MessagingController.prototype.createCampaign),
    ["customers:write"],
  );
});
