import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import {
  hasPermission,
  normalizePermissions,
  expandLegacyUiPermissions,
  toMinorUnits,
  fromMinorUnits,
  formatMinorMoney,
  normalizeCourierStatusText,
  sanitizeCsvCell,
  buildCsv,
  parseCsv,
  normalizeOrderStatus,
  getAllowedNextStatuses,
  canHardDeleteOrder,
  canEditOrderItems,
  canTransitionOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
  normalizePgUrl,
  isPlaceholderSecret,
  parseSentryDsn,
  redactSensitiveData,
  createErrorReporter,
} from "./index";

test("RBAC grants finance:read to staff only when explicitly assigned and supports legacy keys", () => {
  assert.equal(hasPermission("owner", [], "finance:read"), true);
  assert.equal(hasPermission("staff", ["orders:read"], "finance:read"), false);
  assert.equal(hasPermission("staff", ["finance"], "finance:read"), true);
  assert.equal(hasPermission("staff", ["finance:read"], "finance"), true);
  assert.equal(hasPermission("manager", [], "billing:manage", true), true);

  const normalized = normalizePermissions(["finance", "orders.export", "invalid:perm"]);
  assert.deepEqual(normalized.sort(), ["finance:read", "orders:export"]);

  const expanded = expandLegacyUiPermissions("staff", ["finance:read", "orders:read"]);
  assert.equal(expanded.includes("finance"), true);
  assert.equal(expanded.includes("orders"), true);
});

test("Money minor-unit math avoids floating-point drift across currencies", () => {
  assert.equal(toMinorUnits(19.99, "USD"), 1999);
  assert.equal(fromMinorUnits(1999, "USD"), 19.99);
  assert.equal(toMinorUnits(4500, "PKR"), 450000);
  assert.equal(fromMinorUnits(450000, "PKR"), 4500);
  const formattedUsd = formatMinorMoney(12500, "USD");
  assert.match(formattedUsd, /125/);
});

test("Courier status normalizer distinguishes Out For Delivery from Delivered", () => {
  assert.equal(normalizeCourierStatusText("Out For Delivery"), "out_for_delivery");
  assert.equal(normalizeCourierStatusText("Delivered to Customer"), "delivered");
  assert.equal(normalizeCourierStatusText("Out For Return"), "out_for_return");
  assert.equal(normalizeCourierStatusText("Returned to Merchant"), "returned");
  assert.equal(normalizeCourierStatusText("", true), "booked");
  assert.equal(normalizeCourierStatusText("", false), "unassigned");
});

test("CSV serializer neutralizes spreadsheet formula injection", () => {
  assert.equal(sanitizeCsvCell("=cmd|' /C calc'!A0"), `"'=cmd|' /C calc'!A0"`);
  assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), `"'+SUM(A1:A2)"`);
  assert.equal(sanitizeCsvCell("-2+3"), `"'-2+3"`);
  assert.equal(sanitizeCsvCell("@IMPORTXML()"), `"'@IMPORTXML()"`);
  assert.equal(sanitizeCsvCell('Hello "World"'), '"Hello ""World"""');
  const csv = buildCsv(["Customer", "Total"], [["=1+1", 2500]]);
  assert.equal(csv, `"Customer","Total"\r\n"'=1+1","2500"`);
});

test("Order lifecycle enforces draft-only hard delete and canonical transitions", () => {
  assert.equal(canHardDeleteOrder("draft"), true);
  assert.equal(canHardDeleteOrder("pending"), false);
  assert.equal(canHardDeleteOrder("confirmed"), false);
  assert.equal(canHardDeleteOrder("delivered"), false);
  assert.equal(canHardDeleteOrder("cancelled"), false);

  assert.equal(canEditOrderItems("pending"), true);
  assert.equal(canEditOrderItems("processing"), true);
  assert.equal(canEditOrderItems("shipped"), false);
  assert.equal(canEditOrderItems("delivered"), false);

  assert.equal(normalizeOrderStatus("Packing"), "processing");
  assert.equal(normalizeOrderStatus("Out for Delivery"), "out_for_delivery");
  assert.equal(normalizeOrderStatus("Canceled"), "cancelled");

  assert.equal(canTransitionOrderStatus("pending", "confirmed"), true);
  assert.equal(canTransitionOrderStatus("delivered", "cancelled"), false);
  assert.equal(canTransitionOrderStatus("cancelled", "delivered"), false);
  assert.equal(isDeliveredOrderStatus("pending", "delivered"), true);
  assert.equal(isReturnedOrderStatus("pending", "returned"), true);
  assert.deepEqual(getAllowedNextStatuses("returned"), ["returned"]);
  assert.equal(getAllowedNextStatuses("pending").includes("confirmed"), true);
});

test("CSV parser handles quoted commas, BOM, and escaped quotes", () => {
  const parsed = parseCsv('\uFEFFTitle,SKU,Price\r\n"Leather Bag, ""Tan""",BAG-01,129.50\r\n');
  assert.deepEqual(parsed.headers, ["Title", "SKU", "Price"]);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].Title, 'Leather Bag, "Tan"');
  assert.equal(parsed.rows[0].SKU, "BAG-01");
  assert.equal(parsed.rows[0].Price, "129.50");
});

test("normalizePgUrl handles Neon pooler, direct DDL rewrite, channel_binding, and local PG", () => {
  const pooler = normalizePgUrl(
    "postgresql://u:p@ep-abc-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
  );
  assert.equal(pooler.needsSsl, true);
  assert.equal(pooler.isPooler, true);
  assert.equal(pooler.prepare, false);
  assert.equal(pooler.url.includes("channel_binding"), false);

  const direct = normalizePgUrl(
    "postgresql://u:p@ep-abc-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
    { direct: true },
  );
  assert.equal(direct.needsSsl, true);
  assert.equal(direct.isPooler, false);
  assert.equal(direct.prepare, true);
  assert.equal(direct.url.includes("-pooler."), false);

  const local = normalizePgUrl("postgresql://commerce_app:secret@localhost:5432/commerce_os");
  assert.equal(local.needsSsl, false);
  assert.equal(local.isPooler, false);
  assert.equal(local.prepare, true);
});

test("isPlaceholderSecret flags template/weak secrets and accepts strong random hex", () => {
  assert.equal(isPlaceholderSecret(""), true);
  assert.equal(isPlaceholderSecret("short"), true);
  assert.equal(isPlaceholderSecret("dev-only-change-me-to-64-hex-chars-in-production"), true);
  assert.equal(
    isPlaceholderSecret("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
    true,
  );
  assert.equal(isPlaceholderSecret("replace_with_64_hex_char_random_secret"), true);
  assert.equal(isPlaceholderSecret("change_me_strong_password_value"), true);
  assert.equal(isPlaceholderSecret("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), true);

  assert.equal(
    isPlaceholderSecret("9f3e7b1c4d2a8056f1c9e3a4b7d2081f6e4c9a2b5d8013f7e2a6c4d9b1085f23"),
    false,
  );
});

test("parseSentryDsn parses standard and subpath Sentry DSNs", () => {
  const std = parseSentryDsn("https://pubkey123@o456.ingest.sentry.io/789");
  assert.deepEqual(std, {
    endpointUrl: "https://o456.ingest.sentry.io/api/789/envelope/",
    authHeader: "Sentry sentry_version=7, sentry_client=commerceos/1.0, sentry_key=pubkey123",
    projectId: "789",
  });

  const subpath = parseSentryDsn("https://abc999@sentry.internal.company:8443/prefix/42/");
  assert.deepEqual(subpath, {
    endpointUrl: "https://sentry.internal.company:8443/prefix/api/42/envelope/",
    authHeader: "Sentry sentry_version=7, sentry_client=commerceos/1.0, sentry_key=abc999",
    projectId: "42",
  });

  assert.equal(parseSentryDsn(""), null);
  assert.equal(parseSentryDsn("ftp://k@host/1"), null);
  assert.equal(parseSentryDsn("https://host-without-key/1"), null);
});

test("createErrorReporter delivers redacted Sentry envelope and alert webhook and ignores transport failures", async () => {
  const redacted = redactSensitiveData({
    password: "p1",
    nested: { apiToken: "t1", cookie: "c1", safe: "ok" },
  }) as Record<string, unknown>;
  assert.equal(redacted.password, "[REDACTED]");
  assert.deepEqual(redacted.nested, { apiToken: "[REDACTED]", cookie: "[REDACTED]", safe: "ok" });

  let capturedEnvelope: { url: string | undefined; auth: string | undefined; body: string } | null = null;
  let capturedWebhook: { body: string } | null = null;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (req.url === "/api/99/envelope/") {
        capturedEnvelope = {
          url: req.url,
          auth: typeof req.headers["x-sentry-auth"] === "string" ? req.headers["x-sentry-auth"] : undefined,
          body,
        };
        res.writeHead(200, { "content-type": "application/json" }).end('{"id":"ok"}');
        return;
      }
      if (req.url === "/alert") {
        capturedWebhook = { body };
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
        return;
      }
      res.writeHead(404).end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const reporter = createErrorReporter({
      service: "commerce-os-api",
      environment: "production",
      release: "v1.0.0",
      sentryDsn: `http://testpubkey@127.0.0.1:${port}/99`,
      alertWebhookUrl: `http://127.0.0.1:${port}/alert`,
      timeoutMs: 2000,
    });

    assert.equal(reporter.isEnabled(), true);
    const result = await reporter.captureException(new Error("Database connection boom"), {
      requestId: "req-1",
      password: "secret-password",
      apiToken: "secret-api-token",
      cookie: "commerce_os_session=xyz",
    });

    assert.deepEqual(result, { sentrySent: true, webhookSent: true });
    assert.ok(capturedEnvelope);
    assert.equal(
      (capturedEnvelope as { auth?: string }).auth,
      "Sentry sentry_version=7, sentry_client=commerceos/1.0, sentry_key=testpubkey",
    );
    const lines = (capturedEnvelope as { body: string }).body.trim().split("\n");
    assert.equal(lines.length, 3);
    const payload = JSON.parse(lines[2]) as Record<string, any>;
    assert.equal(payload.environment, "production");
    assert.equal(payload.release, "v1.0.0");
    assert.equal(payload.tags.service, "commerce-os-api");
    assert.equal(payload.exception.values[0].value, "Database connection boom");
    assert.equal(payload.extra.requestId, "req-1");
    assert.equal(payload.extra.password, "[REDACTED]");
    assert.equal(payload.extra.apiToken, "[REDACTED]");
    assert.equal(payload.extra.cookie, "[REDACTED]");

    assert.ok(capturedWebhook);
    const alertJson = JSON.parse((capturedWebhook as { body: string }).body) as Record<string, any>;
    assert.equal(alertJson.service, "commerce-os-api");
    assert.equal(alertJson.context.password, "[REDACTED]");

    // Unreachable transport must resolve gracefully without throwing
    const offlineReporter = createErrorReporter({
      service: "commerce-os-api",
      environment: "production",
      sentryDsn: "http://pub@127.0.0.1:1/99",
      alertWebhookUrl: "http://127.0.0.1:1/alert",
      timeoutMs: 300,
    });
    const offlineResult = await offlineReporter.captureException(new Error("offline test"));
    assert.deepEqual(offlineResult, { sentrySent: false, webhookSent: false });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
