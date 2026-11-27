import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, "..");

// Resolve Next.js ESM extensionless specifiers (e.g. 'next/server' & './formatCurrency') in Node 24
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !path.extname(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }
    return nextResolve(specifier, context);
  },
});

const apiClient = await import("../lib/apiClient.js");
const formatCurrency = await import("../lib/formatCurrency.js");
const orderTemplates = await import("../lib/orderPrintTemplates.js");

test("FE-05 / apiClient: extractApiError unwraps structured API error objects without [object Object] and injects tenant headers", async () => {
  assert.equal(apiClient.extractApiError({ error: { message: "Invalid 2FA code", code: "AUTH_2FA" } }), "Invalid 2FA code");
  assert.equal(apiClient.extractApiError({ details: { message: "Detail error" } }), "Detail error");
  assert.equal(apiClient.extractApiError({ error: "Direct error string" }), "Direct error string");
  assert.equal(apiClient.extractApiError({ message: "Top-level message" }), "Top-level message");
  assert.equal(apiClient.extractApiError({ error: { code: "NO_MSG" } }, "Fallback error."), "Fallback error.");
  assert.equal(apiClient.extractApiError(null, "Default fallback."), "Default fallback.");

  apiClient.setActiveTenantHeaders({ workspaceId: "ws-web-1", storeId: "st-web-1" });
  assert.deepEqual(apiClient.getActiveTenantHeaders(), { workspaceId: "ws-web-1", storeId: "st-web-1" });

  let capturedFetch = null;
  globalThis.window = {
    fetch: async (url, init) => {
      capturedFetch = { url, init };
      return new Response("{}", { status: 200 });
    },
  };
  await apiClient.apiFetch("/api/v1/orders", { method: "GET" });
  assert.equal(capturedFetch.url, "/api/v1/orders");
  assert.equal(capturedFetch.init.credentials, "include");
  assert.equal(capturedFetch.init.headers.get("X-Workspace-Id"), "ws-web-1");
  assert.equal(capturedFetch.init.headers.get("X-Store-Id"), "st-web-1");
  delete globalThis.window;
});

test("FE-07 / formatCurrency: preserves fractional precision, compact suffixes, negative amounts & NaN safety", () => {
  assert.equal(formatCurrency.formatTenantMoney(19.99, "USD"), "$19.99");
  assert.equal(formatCurrency.formatTenantMoney(20, "USD"), "$20");
  assert.equal(formatCurrency.formatTenantMoney(-1500.5, "PKR"), "-Rs. 1,500.50");
  assert.equal(formatCurrency.formatTenantMoney(Number.NaN, "USD"), "$0");
  assert.equal(formatCurrency.formatCompactTenantMoney(1500, "USD"), "$1.5k");
  assert.equal(formatCurrency.formatCompactTenantMoney(2300000, "USD"), "$2.3M");
  assert.equal(formatCurrency.getCurrencySymbol("EUR"), "€");
});

test("orderPrintTemplates: normalizes items, computes totals, and escapes XSS in print slips", () => {
  const items = orderTemplates.normalizeOrderItems({
    items: [{ id: "1", name: "<script>alert(1)</script>Kurti", price: 1500, quantity: 2, size: "M" }],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, 2);

  const money = orderTemplates.orderMoney({ total: 3500, deliveryCharges: 250, amountPayableInAdvance: 500 });
  assert.equal(money.total, 3500);
  assert.equal(money.delivery, 250);
  assert.equal(money.subtotal, 3250);
  assert.equal(money.advance, 500);
  assert.equal(money.cod, 3000);

  let printedHtml = "";
  globalThis.window = {
    open: () => ({
      document: {
        open: () => {},
        write: (html) => {
          printedHtml += html;
        },
        close: () => {},
      },
    }),
  };
  orderTemplates.generateBulkOrdersPdf({
    orders: [
      {
        id: "ORD-XSS-1",
        customer: "<script>evil()</script>",
        phone: "03001234567",
        address: "1 Main St",
        city: "Lahore",
        total: 3500,
        items,
      },
    ],
    type: "stitching",
  });
  assert.ok(printedHtml.includes("&lt;script&gt;evil()&lt;/script&gt;"));
  assert.equal(printedHtml.includes("<script>evil()</script>"), false);
  delete globalThis.window;
});

test("Next.js API Proxy (/api/v1/[...path]/route.js): GET, HEAD, POST, multi-cookie, SSE headers, redirect passthrough, abort 499 & offline 502", async () => {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/api/v1/echo")) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.setHeader("Set-Cookie", ["c1=val1; Path=/", "c2=val2; HttpOnly"]);
        res.setHeader("Content-Type", "application/json");
        res.writeHead(200);
        if (req.method !== "HEAD") {
          res.end(
            JSON.stringify({
              method: req.method,
              url: req.url,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        } else {
          res.end();
        }
      });
      return;
    }
    if (req.url === "/api/v1/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("event: connected\ndata: {}\n\n");
      return;
    }
    if (req.url === "/api/v1/redirect") {
      res.writeHead(302, { Location: "https://example.com/other" });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  process.env.API_INTERNAL_URL = `http://127.0.0.1:${port}`;
  const proxyRoute = await import("../app/api/v1/[...path]/route.js");

  const makeReq = (urlPath, method = "GET", body = undefined, signal = undefined) => {
    const req = new Request(`http://localhost:3000${urlPath}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    });
    req.nextUrl = new URL(`http://localhost:3000${urlPath}`);
    return req;
  };

  try {
    // 1. GET with query string & multi Set-Cookie preservation
    const getRes = await proxyRoute.GET(makeReq("/api/v1/echo?foo=bar"), {
      params: Promise.resolve({ path: ["echo"] }),
    });
    assert.equal(getRes.status, 200);
    const cookies = getRes.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    const getBody = await getRes.json();
    assert.equal(getBody.url, "/api/v1/echo?foo=bar");

    // 2. HEAD returns null body & 200
    const headRes = await proxyRoute.HEAD(makeReq("/api/v1/echo", "HEAD"), {
      params: Promise.resolve({ path: ["echo"] }),
    });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    // 3. POST forwards JSON body
    const postRes = await proxyRoute.POST(makeReq("/api/v1/echo", "POST", JSON.stringify({ hello: "world" })), {
      params: Promise.resolve({ path: ["echo"] }),
    });
    const postJson = await postRes.json();
    assert.equal(postJson.body, '{"hello":"world"}');

    // 4. SSE response enforces no-cache, no-transform and X-Accel-Buffering: no
    const sseRes = await proxyRoute.GET(makeReq("/api/v1/stream"), {
      params: Promise.resolve({ path: ["stream"] }),
    });
    assert.equal(sseRes.headers.get("cache-control"), "no-cache, no-transform");
    assert.equal(sseRes.headers.get("x-accel-buffering"), "no");

    // 5. Redirect stays 302 (redirect: "manual")
    const redirRes = await proxyRoute.GET(makeReq("/api/v1/redirect"), {
      params: Promise.resolve({ path: ["redirect"] }),
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get("location"), "https://example.com/other");

    // 6. Aborted signal returns 499
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await proxyRoute.GET(makeReq("/api/v1/echo", "GET", undefined, ac.signal), {
      params: Promise.resolve({ path: ["echo"] }),
    });
    assert.equal(abortedRes.status, 499);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 7. Unreachable upstream port returns 502 UPSTREAM_UNREACHABLE (new fresh query on closed port)
  const downRes = await proxyRoute.GET(makeReq("/api/v1/echo"), {
    params: Promise.resolve({ path: ["echo"] }),
  });
  assert.equal(downRes.status, 502);
  const downJson = await downRes.json();
  assert.equal(downJson.code, "UPSTREAM_UNREACHABLE");
});

test("Frontend RBAC, shell mounting & SSE realtime listener invariants remain intact (FE-01/FE-02/FE-03)", () => {
  const adminSrc = readFileSync(path.join(webRoot, "components/AdminDashboard.js"), "utf8");
  const tenantCtxSrc = readFileSync(path.join(webRoot, "lib/tenantContext.js"), "utf8");
  const drawerSrc = readFileSync(path.join(webRoot, "components/shell/NotificationsAndSecurityDrawer.js"), "utf8");

  assert.ok(adminSrc.includes("<NotificationsAndSecurityDrawer />"), "Notifications drawer must stay mounted");
  assert.ok(adminSrc.includes("hasPermission(roleSlug, perms, area"), "AdminDashboard must use shared RBAC hasPermission");
  assert.ok(adminSrc.includes("subscribeRealtime"), "AdminDashboard must use burst-safe subscribeRealtime");
  assert.ok(tenantCtxSrc.includes('"notification.created"'), "tenantContext must subscribe to notification.created");
  assert.ok(tenantCtxSrc.includes('"courier.synced"'), "tenantContext must subscribe to courier.synced");
  assert.ok(tenantCtxSrc.includes('"settlement.synced"'), "tenantContext must subscribe to settlement.synced");
  assert.ok(drawerSrc.includes("notification.created"), "Drawer must react to notification.created SSE events");
});

test("Next.js /api/health liveness endpoint and next.config.mjs baseline security headers", async () => {
  const healthRoute = await import("../app/api/health/route.js");
  const res = await healthRoute.GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const json = await res.json();
  assert.equal(json.status, "ok");
  assert.equal(json.service, "commerce-os-web");

  const { default: nextConfig } = await import("../next.config.mjs");
  const rules = await nextConfig.headers();
  assert.ok(Array.isArray(rules) && rules.length >= 1);
  const catchAll = rules.find((r) => r.source === "/:path*");
  assert.ok(catchAll);
  const headerMap = Object.fromEntries(catchAll.headers.map((h) => [h.key, h.value]));
  assert.equal(headerMap["X-Content-Type-Options"], "nosniff");
  assert.equal(headerMap["X-Frame-Options"], "DENY");
  assert.equal(headerMap["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.equal(headerMap["Permissions-Policy"], "camera=(), microphone=(), geolocation=()");
});

test("Luxury CommerceOS Landing Page on / and Workspace Dashboard on /workspace wire real order creation, workspace launch & 2FA auth", () => {
  const landingSrc = readFileSync(path.join(webRoot, "components/landing/CommerceLandingPage.js"), "utf8");
  const homePageSrc = readFileSync(path.join(webRoot, "app/page.js"), "utf8");
  const workspacePageSrc = readFileSync(path.join(webRoot, "app/workspace/page.js"), "utf8");
  const adminSrc = readFileSync(path.join(webRoot, "components/AdminDashboard.js"), "utf8");

  assert.ok(homePageSrc.includes("CommerceLandingPage"), "Root / route must render CommerceLandingPage");
  assert.ok(workspacePageSrc.includes("AdminClientWrapper"), "/workspace route must render AdminClientWrapper");
  assert.ok(adminSrc.includes('Dashboard: "/workspace"'), "AdminDashboard Overview route must map to /workspace");
  assert.ok(landingSrc.includes('"/api/v1/orders"'), "Landing page must wire live order creation");
  assert.ok(landingSrc.includes('"/api/v1/auth/register"'), "Landing page must wire new workspace registration");
  assert.ok(landingSrc.includes('"/api/v1/workspaces"'), "Landing page must wire additional workspace creation for signed-in users");
  assert.ok(landingSrc.includes('"/api/v1/auth/2fa/verify"'), "Landing page sign-in modal must enforce mandatory TOTP 2FA verification");
});

test("Dedicated /login and /signup pages render unified AuthPortal with login, register, 2FA, reset & workspace creation", () => {
  const loginPageSrc = readFileSync(path.join(webRoot, "app/login/page.js"), "utf8");
  const signupPageSrc = readFileSync(path.join(webRoot, "app/signup/page.js"), "utf8");
  const portalSrc = readFileSync(path.join(webRoot, "components/auth/AuthPortal.js"), "utf8");

  assert.ok(loginPageSrc.includes('initialMode="login"'), "/login must mount AuthPortal in login mode");
  assert.ok(signupPageSrc.includes('initialMode="register"'), "/signup must mount AuthPortal in register mode");
  assert.ok(portalSrc.includes('"/api/v1/auth/login"'), "AuthPortal must wire /api/v1/auth/login");
  assert.ok(portalSrc.includes('"/api/v1/auth/register"'), "AuthPortal must wire /api/v1/auth/register");
  assert.ok(portalSrc.includes('"/api/v1/auth/2fa/verify"'), "AuthPortal must wire /api/v1/auth/2fa/verify");
  assert.ok(portalSrc.includes('"/api/v1/workspaces"'), "AuthPortal must wire /api/v1/workspaces for signed-in users");
});
