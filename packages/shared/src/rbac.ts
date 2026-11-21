export const PERMISSIONS = [
  "dashboard:read",
  "events:read",
  "events:write",
  "orders:read",
  "orders:write",
  "orders:export",
  "orders:refund",
  "orders:delete",
  "products:read",
  "products:write",
  "products:delete",
  "categories:read",
  "categories:write",
  "inventory:read",
  "inventory:adjust",
  "inventory:batches",
  "customers:read",
  "customers:write",
  "finance:read",
  "finance:write",
  "finance:reconcile",
  "couriers:read",
  "couriers:write",
  "couriers:book",
  "integrations:read",
  "integrations:manage",
  "plugins:read",
  "plugins:manage",
  "settings:read",
  "settings:manage",
  "team:read",
  "team:manage",
  "billing:manage",
  "audit:read",
  "stores:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const SYSTEM_ROLE_SLUGS = [
  "super_admin",
  "owner",
  "admin",
  "manager",
  "staff",
] as const;

export type SystemRoleSlug = (typeof SYSTEM_ROLE_SLUGS)[number];

export const SYSTEM_ROLE_DEFAULTS: Record<SystemRoleSlug, readonly Permission[]> = {
  super_admin: [...PERMISSIONS],
  owner: [...PERMISSIONS],
  admin: PERMISSIONS.filter((p) => p !== "billing:manage"),
  manager: [
    "dashboard:read",
    "events:read",
    "orders:read",
    "orders:write",
    "orders:export",
    "orders:refund",
    "products:read",
    "products:write",
    "categories:read",
    "categories:write",
    "inventory:read",
    "inventory:adjust",
    "inventory:batches",
    "customers:read",
    "customers:write",
    "finance:read",
    "couriers:read",
    "couriers:book",
    "integrations:read",
    "plugins:read",
    "settings:read",
    "audit:read",
  ],
  staff: [
    "dashboard:read",
    "orders:read",
    "orders:write",
    "products:read",
    "categories:read",
    "inventory:read",
    "inventory:adjust",
    "customers:read",
    "couriers:read",
    "couriers:book",
  ],
};

/**
 * Maps legacy single-word permission keys (from the pre-SaaS admin UI)
 * into granular resource:action keys so preserved UI checks continue seamlessly.
 */
export const LEGACY_PERMISSION_MAP: Record<string, Permission> = {
  dashboard: "dashboard:read",
  orders: "orders:read",
  "orders.export": "orders:export",
  products: "products:read",
  inventory: "inventory:read",
  customers: "customers:read",
  finance: "finance:read",
  settings: "settings:manage",
  users: "team:manage",
};

export function normalizePermissions(input: readonly string[] = []): Permission[] {
  const validSet = new Set<string>(PERMISSIONS);
  const out = new Set<Permission>();
  for (const raw of input) {
    const trimmed = String(raw || "").trim();
    if (validSet.has(trimmed)) {
      out.add(trimmed as Permission);
    } else if (LEGACY_PERMISSION_MAP[trimmed]) {
      out.add(LEGACY_PERMISSION_MAP[trimmed]);
    }
  }
  return [...out];
}

export function hasPermission(
  roleSlug: string,
  grantedPermissions: readonly string[],
  required: Permission | string,
  isPlatformSuperAdmin = false,
): boolean {
  if (isPlatformSuperAdmin || roleSlug === "super_admin" || roleSlug === "owner") {
    return true;
  }
  if (!required) return true;
  const canonical = (LEGACY_PERMISSION_MAP[required] ?? required) as Permission;
  const normalized = normalizePermissions(grantedPermissions);
  return normalized.includes(canonical);
}

/**
 * Generates legacy UI-compatible permission flags alongside granular permissions
 * so existing dashboard sidebar guards work without breaking.
 */
export function expandLegacyUiPermissions(
  roleSlug: string,
  grantedPermissions: readonly string[],
  isPlatformSuperAdmin = false,
): string[] {
  const set = new Set<string>(normalizePermissions(grantedPermissions));
  if (isPlatformSuperAdmin || roleSlug === "super_admin" || roleSlug === "owner") {
    for (const p of PERMISSIONS) set.add(p);
  }
  for (const [legacyKey, granular] of Object.entries(LEGACY_PERMISSION_MAP)) {
    if (set.has(granular)) set.add(legacyKey);
  }
  return [...set];
}
