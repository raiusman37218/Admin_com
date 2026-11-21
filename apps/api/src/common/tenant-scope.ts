import { ForbiddenException } from "@nestjs/common";
import { and, eq, inArray, SQL, sql } from "drizzle-orm";
import { AnyPgColumn } from "drizzle-orm/pg-core";
import { TenantContext } from "./decorators/current-tenant.decorator";

/**
 * Resolves the effective list of store IDs a request is authorized to read.
 * - Returns `[tenant.storeId]` when scoped to a single store (already verified by AuthTenantGuard).
 * - Returns `tenant.allowedStoreIds` (possibly empty array!) when in "All Stores" mode for a store-restricted user.
 * - Returns `null` ONLY when in "All Stores" mode for an unrestricted user (`allowedStoreIds === null`).
 */
export function resolveScopedStoreIds(
  tenant: Pick<TenantContext, "storeId" | "allowedStoreIds">,
): string[] | null {
  if (tenant.storeId) {
    if (tenant.allowedStoreIds && !tenant.allowedStoreIds.includes(tenant.storeId)) {
      return [];
    }
    return [tenant.storeId];
  }
  if (tenant.allowedStoreIds !== null) {
    return [...tenant.allowedStoreIds];
  }
  return null;
}

/**
 * Builds a Drizzle WHERE predicate enforcing both workspace isolation AND
 * store-level access scoping (BUG-05 fix: prevents store-restricted members from
 * seeing sibling stores when sending `X-Store-Id: all`).
 */
export function buildStoreScopeCondition(
  workspaceCol: AnyPgColumn,
  storeCol: AnyPgColumn,
  tenant: Pick<TenantContext, "workspaceId" | "storeId" | "allowedStoreIds">,
): SQL {
  const wsCond = eq(workspaceCol, tenant.workspaceId);
  const scopedIds = resolveScopedStoreIds(tenant);
  if (scopedIds === null) {
    return wsCond;
  }
  if (scopedIds.length === 0) {
    return and(wsCond, sql`false`)!;
  }
  if (scopedIds.length === 1) {
    return and(wsCond, eq(storeCol, scopedIds[0]))!;
  }
  return and(wsCond, inArray(storeCol, scopedIds))!;
}

/**
 * Verifies a storeId belongs to the caller's allowedStoreIds before allowing
 * a record mutation or read by ID.
 */
export function assertStoreAllowed(
  tenant: Pick<TenantContext, "allowedStoreIds">,
  storeId: string | null | undefined,
): void {
  if (!storeId || tenant.allowedStoreIds === null) return;
  if (!tenant.allowedStoreIds.includes(storeId)) {
    throw new ForbiddenException("You do not have access to records in this store.");
  }
}
