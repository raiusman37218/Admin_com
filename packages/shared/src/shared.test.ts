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
