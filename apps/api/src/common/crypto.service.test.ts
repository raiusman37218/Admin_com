import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { CryptoService } from "./crypto.service";

test("CryptoService encrypts and decrypts credentials with AES-256-GCM", () => {
  const crypto = new CryptoService();
  const secretPayload = { apiToken: "postex_live_998877", webhookSecret: "whsec_abc123" };
  const ciphertext = crypto.encryptJson(secretPayload);

  assert.equal(ciphertext.startsWith("v1:"), true);
  assert.equal(ciphertext.includes("postex_live_998877"), false);

  const decrypted = crypto.decryptJson<typeof secretPayload>(ciphertext);
  assert.deepEqual(decrypted, secretPayload);
});

test("CryptoService hashes & verifies passwords in constant time", () => {
  const crypto = new CryptoService();
  const hash = crypto.hashPassword("SuperSecure!2026");
  assert.equal(hash.startsWith("scrypt:"), true);
  assert.equal(crypto.verifyPassword("SuperSecure!2026", hash), true);
  assert.equal(crypto.verifyPassword("WrongPassword", hash), false);
});

test("CryptoService verifies HMAC-SHA256 webhooks (hex & base64) and blocks SSRF private URLs", () => {
  const crypto = new CryptoService();
  const body = Buffer.from(JSON.stringify({ id: 42, status: "paid" }), "utf8");
  const secret = "webhook_secret_key";
  const hexSig = createHmac("sha256", secret).update(body).digest("hex");
  const b64Sig = createHmac("sha256", secret).update(body).digest("base64");

  assert.equal(crypto.verifyHmacSha256(body, secret, `sha256=${hexSig}`, "hex"), true);
  assert.equal(crypto.verifyHmacSha256(body, secret, b64Sig, "base64"), true);
  assert.equal(crypto.verifyHmacSha256(body, secret, "tampered", "hex"), false);

  assert.throws(() => crypto.assertSafeExternalUrl("http://127.0.0.1:8080/internal"));
  assert.throws(() => crypto.assertSafeExternalUrl("http://169.254.169.254/latest/meta-data"));
  assert.throws(() => crypto.assertSafeExternalUrl("http://10.0.0.5/admin"));
  assert.doesNotThrow(() => crypto.assertSafeExternalUrl("https://hooks.zapier.com/hooks/catch/123"));
});
