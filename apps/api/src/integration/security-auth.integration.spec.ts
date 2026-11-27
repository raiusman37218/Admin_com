import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { computeTotpCode } from "../common/totp";
import {
  authHeaders,
  createTestApp,
  extractSessionCookie,
  parseJsonBody,
  registerTenant,
  RegisteredTenant,
  TestAppContext,
} from "./test-harness";

let ctx: TestAppContext;
let userA: RegisteredTenant;
let userB: RegisteredTenant;

before(async () => {
  ctx = await createTestApp();
  userA = await registerTenant(ctx, "sec-a");
  userB = await registerTenant(ctx, "sec-b");
});

after(async () => {
  await ctx?.cleanup();
});

test("P6-02A: Mandatory TOTP 2FA login challenge refuses pre-2FA session cookie, blocks replay & burns one-time recovery codes", async () => {
  // 1. Setup & enable 2FA using step - 1 so current step remains valid for first login challenge
  const setupRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/security/2fa/setup",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({}),
  });
  assert.equal(setupRes.statusCode, 201, `2fa/setup failed: ${setupRes.body}`);
  const secret = String(parseJsonBody(setupRes).secret);

  const nowSec = Math.floor(Date.now() / 1000);
  const enableCode = computeTotpCode(secret, nowSec - 30);
  const enableRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/security/2fa/enable",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({ code: enableCode }),
  });
  assert.equal(enableRes.statusCode, 201, `2fa/enable failed: ${enableRes.body}`);
  const recoveryCodes = parseJsonBody(enableRes).recoveryCodes as string[];
  assert.equal(recoveryCodes.length, 8);

  // 2. Login must return requiresTwoFactor + challengeToken and MUST NOT issue commerce_os_session cookie
  const login1 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ email: userA.email, password: userA.password }),
  });
  assert.equal(login1.statusCode, 201, `login1 failed: ${login1.body}`);
  assert.equal(extractSessionCookie(login1), "", "Session cookie MUST NOT be issued prior to 2FA verification!");
  const login1Body = parseJsonBody(login1);
  assert.equal(login1Body.requires2fa, true);
  assert.ok(login1Body.challengeToken);

  // 3. Invalid 2FA code must fail with 401 and leave no session cookie
  const badVerify = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/2fa/verify",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ challengeToken: login1Body.challengeToken, code: "000000" }),
  });
  assert.equal(badVerify.statusCode, 401);
  assert.equal(extractSessionCookie(badVerify), "");

  // 4. Valid current TOTP completes login and issues session cookie
  const currentCode = computeTotpCode(secret, nowSec);
  const verify1 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/2fa/verify",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ challengeToken: login1Body.challengeToken, code: currentCode }),
  });
  assert.equal(verify1.statusCode, 201, `verify1 failed: ${verify1.body}`);
  const sessionAfter2fa = extractSessionCookie(verify1);
  assert.ok(sessionAfter2fa);

  // 5. Replaying the exact same TOTP code on a fresh challenge must fail (replay cache)
  const login2 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ email: userA.email, password: userA.password }),
  });
  const ch2 = String(parseJsonBody(login2).challengeToken);

  const replayRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/2fa/verify",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ challengeToken: ch2, code: currentCode }),
  });
  assert.equal(replayRes.statusCode, 401, "Replayed TOTP step must be rejected");

  // 6. One-time recovery code succeeds once and then is permanently burned
  const recVerify = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/2fa/verify",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ challengeToken: ch2, code: recoveryCodes[0] }),
  });
  assert.equal(recVerify.statusCode, 201, `Recovery verify failed: ${recVerify.body}`);
  assert.ok(extractSessionCookie(recVerify));

  const login3 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ email: userA.email, password: userA.password }),
  });
  const ch3 = String(parseJsonBody(login3).challengeToken);

  const reuseBurnedRec = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/2fa/verify",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ challengeToken: ch3, code: recoveryCodes[0] }),
  });
  assert.equal(reuseBurnedRec.statusCode, 401, "Burned recovery code must be rejected");

  // 7. Disable 2FA requires password + valid code, rejects empty proof
  const weakDisable = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/security/2fa/disable",
    headers: authHeaders(sessionAfter2fa, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({ password: userA.password }),
  });
  assert.equal(weakDisable.statusCode, 400);

  const okDisable = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/security/2fa/disable",
    headers: authHeaders(sessionAfter2fa, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({ password: userA.password, code: recoveryCodes[1] }),
  });
  assert.equal(okDisable.statusCode, 201, `2fa/disable failed: ${okDisable.body}`);
});

test("P6-02B: Invitation acceptance blocks Account Takeover (ATO) for existing users without password verification", async () => {
  const inviteRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/team/invitations",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({
      email: userB.email,
      name: "Existing User B",
      roleSlug: "manager",
      storeIds: [userA.storeId],
    }),
  });
  assert.equal(inviteRes.statusCode, 201, inviteRes.body);
  const rawToken = String(parseJsonBody(inviteRes).invitation.inviteUrl).split("/").pop()!;

  // 1. Token alone must NOT mint a session for existing userB
  const noAuthAccept = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/accept-invite",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ token: rawToken }),
  });
  assert.equal(noAuthAccept.statusCode, 401, "Existing user invite acceptance without auth must return 401");
  assert.equal(extractSessionCookie(noAuthAccept), "");

  // 2. Wrong password must fail with 401
  const wrongPwdAccept = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/accept-invite",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ token: rawToken, password: "WrongPassword!999" }),
  });
  assert.equal(wrongPwdAccept.statusCode, 401);

  // 3. Valid password authenticates existing userB and grants membership in userA's workspace
  const validAccept = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/accept-invite",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ token: rawToken, password: userB.password }),
  });
  assert.equal(validAccept.statusCode, 201, `valid accept-invite failed: ${validAccept.body}`);
});

test("P6-02C: API Keys enforce privilege ceiling, foreign-store rejection, and session-only security restriction", async () => {
  // User B is now a manager (lacks billing:manage). Try creating a custom role granting integrations:manage only, or test via limited role:
  const roleRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/team/roles",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({
      name: "Integrator QA",
      permissions: ["integrations:manage", "orders:read"],
    }),
  });
  assert.equal(roleRes.statusCode, 201, roleRes.body);
  const roleId = String(parseJsonBody(roleRes).role.id);

  // Invite a user with limited custom role (has integrations:manage, lacks billing:manage)
  const limitedEmail = `qa-integrator-${randomUUID().slice(0, 8)}@test.commerceos.local`;
  const invRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/team/invitations",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({ email: limitedEmail, name: "Limited Integrator", roleId }),
  });
  const tok = String(parseJsonBody(invRes).invitation.inviteUrl).split("/").pop()!;
  const accRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/accept-invite",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ token: tok, password: "LimitedUser!2026" }),
  });
  assert.equal(accRes.statusCode, 201, accRes.body);
  const limitedCookie = extractSessionCookie(accRes);
  ctx.trackedUserIds.push(String(parseJsonBody(accRes).user.id));

  // Privilege escalation attempt: request billing:manage in API key -> 403
  const escalateRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/api-keys",
    headers: authHeaders(limitedCookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({
      name: "Escalated Key",
      scopes: ["orders:read", "billing:manage"],
    }),
  });
  assert.equal(escalateRes.statusCode, 403, "API key scope escalation must be rejected");

  // Owner creates scoped orders:read API key
  const ownerKeyRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/api-keys",
    headers: authHeaders(userA.cookie, ctx.origin, { "x-workspace-id": userA.workspaceId }),
    payload: JSON.stringify({ name: "Orders Read Key", scopes: ["orders:read"] }),
  });
  assert.equal(ownerKeyRes.statusCode, 201, ownerKeyRes.body);
  const apiKey = String(parseJsonBody(ownerKeyRes).apiKey.secretKeyOnce);
  assert.ok(apiKey.startsWith("cos_live_"));

  // Valid key works for orders:read
  const okOrders = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/orders",
    headers: { authorization: `Bearer ${apiKey}` },
  });
  assert.equal(okOrders.statusCode, 200);

  // Invalid / foreign X-Store-Id must return 403 (no silent widening!)
  const foreignStore = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/orders",
    headers: { authorization: `Bearer ${apiKey}`, "x-store-id": userB.storeId },
  });
  assert.equal(foreignStore.statusCode, 403);

  // API key blocked on session-only security routes
  const secDenied = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/security/onboarding",
    headers: { authorization: `Bearer ${apiKey}` },
  });
  assert.equal(secDenied.statusCode, 403);
});

test("P6-02D: CsrfGuard fails closed without Origin/Sec-Fetch-Site and blocks non-cos Bearer fallback", async () => {
  // 1. Cookie state mutation without Origin or Sec-Fetch-Site -> 403
  const missingOrigin = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: { cookie: userA.cookie, "content-type": "application/json" },
    payload: JSON.stringify({ product: { title: "CSRF Block", price: 100 } }),
  });
  assert.equal(missingOrigin.statusCode, 403);

  // 2. Cookie state mutation with cross-origin Origin -> 403
  const evilOrigin = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: { cookie: userA.cookie, origin: "https://evil.example.com", "content-type": "application/json" },
    payload: JSON.stringify({ product: { title: "CSRF Evil Origin", price: 100 } }),
  });
  assert.equal(evilOrigin.statusCode, 403);

  // 3. Invalid non-cos Bearer header alongside valid session cookie must return 401 (not cookie fallback!)
  const nonCosBearer = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: {
      cookie: userA.cookie,
      origin: ctx.origin,
      authorization: "Bearer arbitrary_dummy_token",
      "content-type": "application/json",
    },
    payload: JSON.stringify({ product: { title: "Bearer Bypass", price: 100 } }),
  });
  assert.equal(nonCosBearer.statusCode, 401);
});

test("P6-02E: Password change revokes sibling sessions and forgot-password enforces per-email rate limit", async () => {
  // 1. User B creates 2 active sessions (userB.cookie is session 1; login for session 2)
  const loginB2 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ email: userB.email, password: userB.password }),
  });
  assert.equal(loginB2.statusCode, 201);
  const cookieB2 = extractSessionCookie(loginB2);
  assert.ok(cookieB2);

  // Session 2 changes password -> Session 1 must become invalid (401)
  const newPassword = "UpdatedStrongPass!2026";
  const chgRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/security/change-password",
    headers: authHeaders(cookieB2, ctx.origin, { "x-workspace-id": userB.workspaceId }),
    payload: JSON.stringify({ currentPassword: userB.password, newPassword }),
  });
  assert.equal(chgRes.statusCode, 201, chgRes.body);

  const meSession1 = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/auth/me",
    headers: { cookie: userB.cookie },
  });
  assert.equal(meSession1.statusCode, 401, "Sibling session must be revoked on password change");

  const meSession2 = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/auth/me",
    headers: { cookie: cookieB2 },
  });
  assert.equal(meSession2.statusCode, 200, "Active password-changing session must remain valid");

  // 2. Forgot-password rate limit: per-email (3) stays generic anti-enumerating, and 6th request per IP returns 429
  for (let i = 1; i <= 5; i++) {
    const r = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: ctx.origin, "content-type": "application/json" },
      payload: JSON.stringify({ email: userB.email }),
    });
    assert.equal(r.statusCode, 201, `forgot-password #${i} failed: ${r.body}`);
  }
  const rateLimited = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/forgot-password",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({ email: userB.email }),
  });
  assert.equal(rateLimited.statusCode, 429, "6th forgot-password attempt from same IP must trigger 429 rate limit");
});
