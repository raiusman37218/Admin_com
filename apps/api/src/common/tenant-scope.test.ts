import test from "node:test";
import assert from "node:assert/strict";
import { assertStoreAllowed, resolveScopedStoreIds } from "./tenant-scope";

test("resolveScopedStoreIds enforces allowedStoreIds when in All Stores mode (BUG-05)", () => {
  // Unrestricted user in All Stores mode
  assert.equal(resolveScopedStoreIds({ storeId: null, allowedStoreIds: null }), null);

  // Unrestricted user in Single Store mode
  assert.deepEqual(resolveScopedStoreIds({ storeId: "store-a", allowedStoreIds: null }), ["store-a"]);

  // Store-restricted user sending X-Store-Id: all MUST still be restricted to allowedStoreIds
  assert.deepEqual(
    resolveScopedStoreIds({ storeId: null, allowedStoreIds: ["store-a"] }),
    ["store-a"],
  );

  // Store-restricted user with multiple allowed stores in All Stores mode
  assert.deepEqual(
    resolveScopedStoreIds({ storeId: null, allowedStoreIds: ["store-a", "store-b"] }),
    ["store-a", "store-b"],
  );

  // Store-restricted user requesting an unauthorized store gets empty list (deny-all)
  assert.deepEqual(
    resolveScopedStoreIds({ storeId: "store-c", allowedStoreIds: ["store-a"] }),
    [],
  );
});

test("assertStoreAllowed throws ForbiddenException for sibling store records", () => {
  assert.doesNotThrow(() => assertStoreAllowed({ allowedStoreIds: null }, "store-x"));
  assert.doesNotThrow(() => assertStoreAllowed({ allowedStoreIds: ["store-a"] }, "store-a"));
  assert.throws(
    () => assertStoreAllowed({ allowedStoreIds: ["store-a"] }, "store-b"),
    /do not have access/,
  );
});
