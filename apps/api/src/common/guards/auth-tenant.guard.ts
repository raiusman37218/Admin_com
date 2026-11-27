import { randomUUID } from "node:crypto";
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, gt, isNull } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { expandLegacyUiPermissions, hasPermission, Permission } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  apiKeys,
  roles,
  sessions,
  storeMembers,
  stores,
  users,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { CryptoService } from "../crypto.service";
import { TenantContext } from "../decorators/current-tenant.decorator";
import {
  IS_PUBLIC_ROUTE_KEY,
  PERMISSIONS_METADATA_KEY,
} from "../decorators/permissions.decorator";

export const SESSION_COOKIE_NAME = "commerce_os_session";

type FastifyRequestWithTenant = FastifyRequest & {
  cookies?: Record<string, string | undefined>;
  tenantContext?: TenantContext;
};

@Injectable()
export class AuthTenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<FastifyRequestWithTenant>();
    const requiredPermissions =
      this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_METADATA_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) || [];

    const requestId =
      String(request.headers["x-request-id"] || "").trim() || randomUUID();
    // Rely strictly on Fastify's trustProxy-validated request.ip (never trust spoofable CF-Connecting-IP blindly)
    const ipAddress = request.ip || "unknown";

    const authHeader = String(request.headers.authorization || "").trim();
    const hasBearer = authHeader.toLowerCase().startsWith("bearer ");
    const bearerToken = hasBearer ? authHeader.slice(7).trim() : "";
    const cookieToken = request.cookies?.[SESSION_COOKIE_NAME] || "";

    let tenantContext: TenantContext | null = null;

    if (hasBearer) {
      // Never fall back to cookie auth when an Authorization: Bearer header is supplied (prevents CSRF bypass)
      if (!bearerToken.startsWith("cos_")) {
        throw new UnauthorizedException("Invalid Bearer API key format.");
      }
      tenantContext = await this.authenticateApiKey(bearerToken, request, requestId, ipAddress);
    } else if (cookieToken) {
      tenantContext = await this.authenticateSession(cookieToken, request, requestId, ipAddress);
    }

    if (!tenantContext) {
      throw new UnauthorizedException("Please sign in to access this workspace.");
    }

    for (const perm of requiredPermissions) {
      if (
        !hasPermission(
          tenantContext.roleSlug,
          tenantContext.permissions,
          perm,
          tenantContext.isPlatformSuperAdmin,
        )
      ) {
        throw new ForbiddenException(`Missing required permission: ${perm}`);
      }
    }

    request.tenantContext = tenantContext;
    return true;
  }

  private async authenticateApiKey(
    rawKey: string,
    request: FastifyRequestWithTenant,
    requestId: string,
    ipAddress: string,
  ): Promise<TenantContext | null> {
    const keyHash = this.crypto.sha256(rawKey);
    return this.dbService.withPlatformScope(async (tx) => {
      const [keyRow] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
        .limit(1);

      if (!keyRow) return null;
      if (keyRow.expiresAt && keyRow.expiresAt.getTime() < Date.now()) return null;

      const [ws] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, keyRow.workspaceId))
        .limit(1);
      if (!ws || ws.status !== "active") return null;

      const requestedStoreId = String(request.headers["x-store-id"] || "").trim() || keyRow.storeId;
      if (keyRow.storeId && requestedStoreId && requestedStoreId !== keyRow.storeId) {
        throw new ForbiddenException("API key is scoped to a different store.");
      }

      let resolvedStore: typeof stores.$inferSelect | undefined;
      if (requestedStoreId && requestedStoreId !== "all") {
        [resolvedStore] = await tx
          .select()
          .from(stores)
          .where(
            and(
              eq(stores.id, requestedStoreId),
              eq(stores.workspaceId, ws.id),
              eq(stores.status, "active"),
            ),
          )
          .limit(1);
        if (!resolvedStore) {
          throw new ForbiddenException("Requested store is inactive or does not belong to this workspace.");
        }
      }

      await tx
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, keyRow.id));

      return {
        userId: keyRow.createdBy || keyRow.id,
        email: `apikey:${keyRow.keyPrefix}@system`,
        name: keyRow.name,
        isPlatformSuperAdmin: false,
        apiKeyId: keyRow.id,
        workspaceId: ws.id,
        workspaceSlug: ws.slug,
        workspaceName: ws.name,
        defaultCurrency: ws.defaultCurrency,
        storeId: resolvedStore?.id || keyRow.storeId || null,
        storeCurrency: resolvedStore?.currencyCode || ws.defaultCurrency,
        roleSlug: "api_key",
        roleName: "API Key",
        permissions: keyRow.scopes || [],
        allowedStoreIds: keyRow.storeId ? [keyRow.storeId] : null,
        requestId,
        ipAddress,
      };
    });
  }

  private async authenticateSession(
    rawCookie: string,
    request: FastifyRequestWithTenant,
    requestId: string,
    ipAddress: string,
  ): Promise<TenantContext | null> {
    const tokenHash = this.crypto.sha256(rawCookie);
    return this.dbService.withPlatformScope(async (tx) => {
      const [sessionJoin] = await tx
        .select({
          session: sessions,
          user: users,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(
          and(
            eq(sessions.tokenHash, tokenHash),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!sessionJoin || sessionJoin.user.status !== "active") return null;
      const sessionRow = sessionJoin.session;
      const userRow = sessionJoin.user;

      const headerWorkspaceId = String(request.headers["x-workspace-id"] || "").trim();
      const targetWorkspaceId = headerWorkspaceId || sessionRow.activeWorkspaceId || "";

      const memberships = await tx
        .select({
          member: workspaceMembers,
          role: roles,
          workspace: workspaces,
        })
        .from(workspaceMembers)
        .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(
          and(
            eq(workspaceMembers.userId, userRow.id),
            eq(workspaceMembers.status, "active"),
            eq(workspaces.status, "active"),
          ),
        );

      if (!memberships.length) return null;

      const active =
        (targetWorkspaceId
          ? memberships.find((m) => m.workspace.id === targetWorkspaceId)
          : memberships[0]) || null;

      if (!active) {
        throw new ForbiddenException("You do not have access to the requested workspace.");
      }

      // Store-level access scoping (if store_members rows exist for this member)
      const memberStoreRows = await tx
        .select()
        .from(storeMembers)
        .where(eq(storeMembers.workspaceMemberId, active.member.id));

      const allowedStoreIds =
        memberStoreRows.length > 0 && active.role.slug !== "owner" && !userRow.isPlatformSuperAdmin
          ? memberStoreRows.map((sm) => sm.storeId)
          : null;

      const workspaceStores = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, active.workspace.id), eq(stores.status, "active")));

      const headerStoreId = String(request.headers["x-store-id"] || "").trim();
      const sessionStoreFallback =
        headerWorkspaceId && headerWorkspaceId !== sessionRow.activeWorkspaceId
          ? ""
          : sessionRow.activeStoreId || "";
      const requestedStoreId = headerStoreId === "all" ? "" : headerStoreId || sessionStoreFallback;

      let activeStore: typeof stores.$inferSelect | null = null;
      if (requestedStoreId) {
        activeStore = workspaceStores.find((s) => s.id === requestedStoreId) || null;
        if (!activeStore) {
          throw new ForbiddenException("Requested store does not belong to this workspace.");
        }
        if (allowedStoreIds && !allowedStoreIds.includes(activeStore.id)) {
          throw new ForbiddenException("You do not have access to this store.");
        }
      } else if (workspaceStores.length > 0 && headerStoreId !== "all") {
        activeStore = allowedStoreIds
          ? workspaceStores.find((s) => allowedStoreIds.includes(s.id)) || null
          : workspaceStores[0];
      }

      // Check optional store-specific role override (enforced in both single-store and All Stores modes)
      let effectiveRoleSlug = active.role.slug;
      let effectiveRoleName = active.role.name;
      let effectivePermissions = active.role.permissions || [];

      if (activeStore) {
        const overrideRow = memberStoreRows.find((sm) => sm.storeId === activeStore!.id);
        if (overrideRow?.roleOverrideId) {
          const [overrideRole] = await tx
            .select()
            .from(roles)
            .where(
              and(
                eq(roles.id, overrideRow.roleOverrideId),
                eq(roles.workspaceId, active.workspace.id),
              ),
            )
            .limit(1);
          if (overrideRole) {
            effectiveRoleSlug = overrideRole.slug;
            effectiveRoleName = overrideRole.name;
            effectivePermissions = overrideRole.permissions || [];
          }
        }
      } else if (allowedStoreIds && memberStoreRows.some((sm) => Boolean(sm.roleOverrideId))) {
        // In "All Stores" mode for a store-restricted member with store role overrides,
        // compute the least-privileged intersection so X-Store-Id: all never escalates permissions.
        const overrideRoleIds = [
          ...new Set(memberStoreRows.map((sm) => sm.roleOverrideId).filter(Boolean) as string[]),
        ];
        const overrideRoles = await Promise.all(
          overrideRoleIds.map((rid) =>
            tx
              .select()
              .from(roles)
              .where(and(eq(roles.id, rid), eq(roles.workspaceId, active.workspace.id)))
              .limit(1)
              .then((r) => r[0]),
          ),
        );
        const roleById = new Map(overrideRoles.filter(Boolean).map((r) => [r!.id, r!]));
        const permSets: Set<string>[] = memberStoreRows.map((sm) => {
          const override = sm.roleOverrideId ? roleById.get(sm.roleOverrideId) : null;
          const rSlug = override?.slug || active.role.slug;
          const rPerms = override?.permissions || active.role.permissions || [];
          return new Set(expandLegacyUiPermissions(rSlug, rPerms, false));
        });
        if (permSets.length > 0) {
          const intersection = [...permSets[0]].filter((p) => permSets.every((s) => s.has(p)));
          effectiveRoleSlug = "custom_scoped";
          effectiveRoleName = `${active.role.name} (Scoped)`;
          effectivePermissions = intersection;
        }
      }

      return {
        userId: userRow.id,
        email: userRow.email,
        name: userRow.name,
        isPlatformSuperAdmin: userRow.isPlatformSuperAdmin,
        sessionId: sessionRow.id,
        workspaceId: active.workspace.id,
        workspaceSlug: active.workspace.slug,
        workspaceName: active.workspace.name,
        defaultCurrency: active.workspace.defaultCurrency,
        storeId: activeStore?.id || null,
        storeCurrency: activeStore?.currencyCode || active.workspace.defaultCurrency,
        roleSlug: effectiveRoleSlug,
        roleName: effectiveRoleName,
        permissions: expandLegacyUiPermissions(
          effectiveRoleSlug,
          effectivePermissions,
          userRow.isPlatformSuperAdmin,
        ),
        allowedStoreIds,
        requestId,
        ipAddress,
      };
    });
  }
}
