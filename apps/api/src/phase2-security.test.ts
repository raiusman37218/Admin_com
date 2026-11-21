import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { ExecutionContext, ForbiddenException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { CryptoService } from "./common/crypto.service";
import { CsrfGuard } from "./common/guards/csrf.guard";
import { SESSION_COOKIE_NAME } from "./common/guards/auth-tenant.guard";
import {
  computeTotpCode,
  consumeRecoveryCode,
  generateBase32Secret,
  generateRecoveryCodes,
  verifyTotpCodeWithStep,
} from "./common/totp";
import { AuthController } from "./modules/auth/auth.controller";
import { IS_PUBLIC_ROUTE_KEY } from "./common/decorators/permissions.decorator";

function makeHttpContext(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

test("CsrfGuard enforces fail-closed Origin/Sec-Fetch-Site and blocks non-cos_ Bearer bypass", () => {
  const guard = new CsrfGuard();

  // Safe GET allowed
  assert.equal(guard.canActivate(makeHttpContext({ method: "GET", url: "/api/v1/orders", headers: {}, cookies: {} })), true);

  // Valid Bearer cos_ API key bypasses CSRF
  assert.equal(
    guard.canActivate(
      makeHttpContext({
        method: "POST",
        url: "/api/v1/orders",
        headers: { authorization: "Bearer cos_live_abc123" },
        cookies: { [SESSION_COOKIE_NAME]: "sess" },
      }),
    ),
    true,
  );

  // Dummy non-cos_ Bearer header + session cookie must NOT bypass CSRF
  assert.throws(
    () =>
      guard.canActivate(
        makeHttpContext({
          method: "POST",
          url: "/api/v1/orders",
          headers: { authorization: "Bearer dummy", "sec-fetch-site": "cross-site" },
          cookies: { [SESSION_COOKIE_NAME]: "sess" },
        }),
      ),
    (err: unknown) => err instanceof ForbiddenException,
  );

  // Missing Origin, Referer, and Sec-Fetch-Site on cookie mutation must FAIL CLOSED
  assert.throws(
    () =>
      guard.canActivate(
        makeHttpContext({
          method: "POST",
          url: "/api/v1/orders",
          headers: {},
          cookies: { [SESSION_COOKIE_NAME]: "sess" },
        }),
      ),
    (err: unknown) => err instanceof ForbiddenException,
  );

  // Allowed Origin passes
  assert.equal(
    guard.canActivate(
      makeHttpContext({
        method: "POST",
        url: "/api/v1/orders",
        headers: { origin: "http://localhost:3000" },
        cookies: { [SESSION_COOKIE_NAME]: "sess" },
      }),
    ),
    true,
  );

  // Foreign Origin rejected
  assert.throws(
    () =>
      guard.canActivate(
        makeHttpContext({
          method: "POST",
          url: "/api/v1/orders",
          headers: { origin: "https://evil.example" },
          cookies: { [SESSION_COOKIE_NAME]: "sess" },
        }),
      ),
    (err: unknown) => err instanceof ForbiddenException,
  );
});

test("CryptoService blocks SSRF IPv6/CGNAT/Docker hostnames, supports async scrypt, and enforces 16-byte GCM tags", async () => {
  const crypto = new CryptoService();

  for (const badUrl of [
    "http://[::ffff:127.0.0.1]/admin",
    "http://[::]/",
    "http://100.64.0.1/internal",
    "http://postgres:5432/",
    "http://valkey:6379/",
    "https://user:pass@hooks.example.com/cb",
  ]) {
    assert.throws(() => crypto.assertSafeExternalUrl(badUrl), `Expected SSRF block for ${badUrl}`);
  }

  const hash = await crypto.hashPasswordAsync("StrongPass!2026");
  assert.equal(await crypto.verifyPasswordAsync("StrongPass!2026", hash), true);
  assert.equal(await crypto.verifyPasswordAsync("WrongPass!2026", hash), false);

  // Truncated GCM auth tag must be rejected
  const ct = crypto.encryptJson({ apiToken: "secret-123" });
  const parts = ct.split(":");
  const tamperedShortTag = [parts[0], parts[1], Buffer.from("short").toString("base64url"), parts[3]].join(":");
  assert.throws(() => crypto.decryptJson(tamperedShortTag));
});

test("TOTP replay protection rejects reused step and recovery codes burn on single use", () => {
  const secret = generateBase32Secret(20);
  const nowSec = 1_700_000_000;
  const code = computeTotpCode(secret, nowSec);

  const step1 = verifyTotpCodeWithStep(secret, code, nowSec, null);
  assert.ok(typeof step1 === "number");

  // Replaying same code with lastUsedStep === step1 must be rejected!
  const replay = verifyTotpCodeWithStep(secret, code, nowSec, step1);
  assert.equal(replay, null);

  // Next 30s window code succeeds
  const nextCode = computeTotpCode(secret, nowSec + 30);
  const step2 = verifyTotpCodeWithStep(secret, nextCode, nowSec + 30, step1);
  assert.equal(step2, step1 + 1);

  // Recovery codes: single-use burn
  const { plain, hashes } = generateRecoveryCodes(8);
  assert.equal(plain.length, 8);
  const firstUse = consumeRecoveryCode(plain[0], hashes);
  assert.equal(firstUse.matched, true);
  assert.equal(firstUse.remainingHashes.length, 7);

  // Reusing same recovery code fails
  const secondUse = consumeRecoveryCode(plain[0], firstUse.remainingHashes);
  assert.equal(secondUse.matched, false);
});

test("AuthController registers Phase 2 2FA challenge, password reset, and session management routes", () => {
  const prefix = String(Reflect.getMetadata(PATH_METADATA, AuthController) || "").replace(/^\/+|\/+$/g, "");
  const routes: Array<{ method: string; path: string; isPublic: boolean }> = [];
  for (const prop of Object.getOwnPropertyNames(AuthController.prototype)) {
    if (prop === "constructor") continue;
    const fn = AuthController.prototype[prop as keyof AuthController];
    if (typeof fn !== "function") continue;
    const methodNum = Reflect.getMetadata(METHOD_METADATA, fn);
    const subPath = Reflect.getMetadata(PATH_METADATA, fn);
    if (methodNum === undefined || subPath === undefined) continue;
    routes.push({
      method: RequestMethod[methodNum] || String(methodNum),
      path: `/${[prefix, String(subPath).replace(/^\/+/, "")].filter(Boolean).join("/")}`,
      isPublic: Boolean(Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, fn)),
    });
  }

  const find = (m: string, p: string) => routes.find((r) => r.method === m && r.path === p);
  assert.equal(find("POST", "/api/v1/auth/2fa/verify")?.isPublic, true);
  assert.equal(find("POST", "/api/v1/auth/forgot-password")?.isPublic, true);
  assert.equal(find("POST", "/api/v1/auth/reset-password")?.isPublic, true);
  assert.equal(find("GET", "/api/v1/auth/sessions")?.isPublic, false);
  assert.equal(find("DELETE", "/api/v1/auth/sessions/:id")?.isPublic, false);
});
