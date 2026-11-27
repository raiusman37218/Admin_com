import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  hasPermission,
  normalizePermissions,
  PERMISSIONS,
  SYSTEM_ROLE_DEFAULTS,
} from "@commerce-os/shared";
import { getEnv } from "../../config/env";
import { DatabaseService } from "../../db";
import {
  apiKeys,
  auditLogs,
  courierAccounts,
  crmAutomationRules,
  customers,
  financeAccounts,
  financeSettings,
  inventoryLocations,
  loyaltyPrograms,
  messagingAccounts,
  orders,
  products,
  productVariants,
  roles,
  sessions,
  storeMembers,
  stores,
  subscriptions,
  users,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { computeOnboardingProgress } from "./onboarding-progress";
import { CryptoService } from "../../common/crypto.service";
import { AuditService } from "../../common/audit.service";
import { QueuesService } from "../../common/queues.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";

const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(2, "Workspace name must be at least 2 characters.").max(120),
  storeName: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().min(2, "Store name must be at least 2 characters.").max(120).optional(),
  ),
  defaultCurrency: z.string().trim().length(3).default("USD"),
  countryCode: z.string().trim().length(2).optional().default("US"),
  timezone: z.string().trim().max(64).default("UTC"),
  activate: z.boolean().optional().default(false),
});

const CreateStoreSchema = z.object({
  name: z.string().trim().min(2).max(120),
  platformType: z.enum(["native", "shopify", "woocommerce", "custom_headless"]).default("native"),
  currencyCode: z.string().trim().length(3).default("USD"),
  countryCode: z.string().trim().length(2).default("US"),
  domain: z.string().trim().max(200).optional(),
});

const InviteMemberSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(10).max(128),
  roleSlug: z.string().trim().optional(),
  role: z.string().trim().optional(),
  permissions: z.array(z.string()).optional(),
  storeIds: z.array(z.string().uuid()).optional(),
});

const CreateRoleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  permissions: z.array(z.string()).min(1),
});

const CreateApiKeySchema = z.object({
  name: z.string().trim().min(2).max(100),
  storeId: z.string().uuid().optional().nullable(),
  scopes: z.array(z.string()).default(["orders:read", "orders:write", "products:read", "inventory:read"]),
});

function toSlug(v: string): string {
  return (
    v
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || `item-${Date.now().toString(36)}`
  );
}

@Controller("api/v1")
export class WorkspacesController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly queues: QueuesService,
  ) {}

  // --- WORKSPACES ---

  @Post("workspaces")
  async createWorkspace(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("Workspace creation requires an interactive browser session.");
    }
    const input = CreateWorkspaceSchema.parse(rawBody);
    const currency = input.defaultCurrency.toUpperCase();

    return this.dbService.withPlatformScope(async (tx) => {
      const [ws] = await tx
        .insert(workspaces)
        .values({
          name: input.name,
          slug: `${toSlug(input.name)}-${Date.now().toString(36).slice(-4)}`,
          defaultCurrency: currency,
          timezone: input.timezone,
        })
        .returning();

      let ownerRoleId = "";
      for (const [slug, perms] of Object.entries(SYSTEM_ROLE_DEFAULTS)) {
        if (slug === "super_admin") continue;
        const [r] = await tx
          .insert(roles)
          .values({
            workspaceId: ws.id,
            slug,
            name: slug.charAt(0).toUpperCase() + slug.slice(1),
            isSystem: true,
            permissions: [...perms],
          })
          .returning();
        if (slug === "owner") ownerRoleId = r.id;
      }

      await tx.insert(workspaceMembers).values({
        workspaceId: ws.id,
        userId: tenant.userId,
        roleId: ownerRoleId,
        status: "active",
      });

      await tx.insert(subscriptions).values({
        workspaceId: ws.id,
        planCode: "starter",
        billingCycle: "monthly",
        paymentMethod: "card",
        status: "trialing",
        maxStores: 2,
        maxMembers: 5,
        maxMonthlyOrders: 1500,
        trialEndsAt: new Date(Date.now() + 14 * 86400 * 1000),
      });
      const [store] = await tx
        .insert(stores)
        .values({
          workspaceId: ws.id,
          name: input.storeName || `${input.name} Store`,
          slug: "primary-store",
          platformType: "native",
          currencyCode: currency,
          countryCode: input.countryCode.toUpperCase(),
        })
        .returning();

      await tx.insert(inventoryLocations).values({
        workspaceId: ws.id,
        storeId: store.id,
        name: "Primary Warehouse",
        code: "MAIN",
        isDefault: true,
      });

      await tx.insert(financeAccounts).values([
        {
          workspaceId: ws.id,
          slug: "operating_bank",
          name: "Operating Bank Account",
          kind: "bank",
          currencyCode: currency,
          sortOrder: 1,
        },
        {
          workspaceId: ws.id,
          slug: "cod_receivables",
          name: "Courier / COD Wallet",
          kind: "courier_wallet",
          currencyCode: currency,
          sortOrder: 2,
        },
        {
          workspaceId: ws.id,
          slug: "cash_on_hand",
          name: "Cash on Hand",
          kind: "cash",
          currencyCode: currency,
          sortOrder: 3,
        },
      ]);
      await tx.insert(financeSettings).values({ workspaceId: ws.id });

      await this.audit.log(
        {
          workspaceId: ws.id,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: "owner",
          action: "workspace.created",
          entityType: "workspace",
          entityId: ws.id,
          newValue: { name: ws.name, defaultCurrency: currency },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      if (input.activate && tenant.sessionId) {
        await tx
          .update(sessions)
          .set({
            activeWorkspaceId: ws.id,
            activeStoreId: store.id,
          })
          .where(eq(sessions.id, tenant.sessionId));
      }

      return { success: true, activated: Boolean(input.activate && tenant.sessionId), workspace: ws, store };
    });
  }

  @Patch("workspaces/current")
  @RequirePermissions("settings:manage")
  async updateCurrentWorkspace(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { name?: string; logoUrl?: string; defaultCurrency?: string; timezone?: string; featureFlags?: Record<string, boolean> },
  ) {
    return this.dbService.withPlatformScope(async (tx) => {
      const [existing] = await tx.select().from(workspaces).where(eq(workspaces.id, tenant.workspaceId)).limit(1);
      if (!existing) throw new BadRequestException("Workspace not found.");

      const [updated] = await tx
        .update(workspaces)
        .set({
          ...(body.name ? { name: body.name.trim().slice(0, 120) } : {}),
          ...(body.logoUrl !== undefined ? { logoUrl: body.logoUrl || null } : {}),
          ...(body.defaultCurrency ? { defaultCurrency: body.defaultCurrency.toUpperCase().slice(0, 3) } : {}),
          ...(body.timezone ? { timezone: body.timezone.slice(0, 64) } : {}),
          ...(body.featureFlags ? { featureFlags: { ...(existing.featureFlags || {}), ...body.featureFlags } } : {}),
        })
        .where(eq(workspaces.id, tenant.workspaceId))
        .returning();

      return { success: true, workspace: updated };
    });
  }

  // --- STORES ---

  @Get("stores")
  async listStores(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const list = await tx
        .select()
        .from(stores)
        .where(eq(stores.workspaceId, tenant.workspaceId));
      const filtered = tenant.allowedStoreIds
        ? list.filter((s) => tenant.allowedStoreIds!.includes(s.id))
        : list;
      return { success: true, stores: filtered };
    });
  }

  @Post("stores")
  @RequirePermissions("stores:manage")
  async createStore(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateStoreSchema.parse(rawBody);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);
      const currentStores = await tx
        .select({ id: stores.id })
        .from(stores)
        .where(eq(stores.workspaceId, tenant.workspaceId));

      if (sub && currentStores.length >= sub.maxStores) {
        throw new BadRequestException(
          `Your current plan allows up to ${sub.maxStores} stores. Upgrade to add more.`,
        );
      }

      const [store] = await tx
        .insert(stores)
        .values({
          workspaceId: tenant.workspaceId,
          name: input.name,
          slug: `${toSlug(input.name)}-${Date.now().toString(36).slice(-4)}`,
          platformType: input.platformType,
          currencyCode: input.currencyCode.toUpperCase(),
          countryCode: input.countryCode.toUpperCase(),
          domain: input.domain || null,
        })
        .returning();

      await tx.insert(inventoryLocations).values({
        workspaceId: tenant.workspaceId,
        storeId: store.id,
        name: "Default Warehouse",
        code: "MAIN",
        isDefault: true,
      });

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "store.created",
          entityType: "store",
          entityId: store.id,
          newValue: { name: store.name, platformType: store.platformType, currencyCode: store.currencyCode },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, store };
    });
  }

  @Patch("stores/:storeId")
  @RequirePermissions("stores:manage")
  async updateStore(
    @CurrentTenant() tenant: TenantContext,
    @Param("storeId") storeId: string,
    @Body()
    body: {
      name?: string;
      platformType?: "native" | "shopify" | "woocommerce" | "custom_headless";
      currencyCode?: string;
      countryCode?: string;
      domain?: string | null;
      status?: "active" | "paused" | "archived";
    },
  ) {
    assertStoreAllowed(tenant, storeId);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.id, storeId), eq(stores.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Store not found.");

      const [updated] = await tx
        .update(stores)
        .set({
          ...(body.name ? { name: body.name.trim().slice(0, 120) } : {}),
          ...(body.platformType ? { platformType: body.platformType } : {}),
          ...(body.currencyCode ? { currencyCode: body.currencyCode.trim().toUpperCase().slice(0, 3) } : {}),
          ...(body.countryCode ? { countryCode: body.countryCode.trim().toUpperCase().slice(0, 2) } : {}),
          ...(body.domain !== undefined ? { domain: body.domain ? body.domain.trim().slice(0, 200) : null } : {}),
          ...(body.status ? { status: body.status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(stores.id, storeId))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "store.updated",
          entityType: "store",
          entityId: storeId,
          previousValue: { name: existing.name, currencyCode: existing.currencyCode, status: existing.status },
          newValue: { name: updated.name, currencyCode: updated.currencyCode, status: updated.status },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, store: updated };
    });
  }

  @Get("settings")
  @RequirePermissions("settings:read")
  async getSettings(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const allStores = await tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId));
      const allowedStores = tenant.allowedStoreIds
        ? allStores.filter((s) => tenant.allowedStoreIds!.includes(s.id))
        : allStores;
      const store = tenant.storeId
        ? allowedStores.find((s) => s.id === tenant.storeId)
        : allowedStores[0];
      return {
        success: true,
        settings: store?.settings || {},
        store,
      };
    });
  }

  @Patch("settings")
  @RequirePermissions("settings:manage")
  async updateSettings(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { settings?: Record<string, unknown> },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const allStores = await tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId));
      const allowedStores = tenant.allowedStoreIds
        ? allStores.filter((s) => tenant.allowedStoreIds!.includes(s.id))
        : allStores;
      const store = tenant.storeId
        ? allowedStores.find((s) => s.id === tenant.storeId)
        : allowedStores[0];

      if (!store) throw new BadRequestException("No accessible active store found.");
      assertStoreAllowed(tenant, store.id);

      const nextSettings = { ...(store.settings || {}), ...(body.settings || {}) };
      // Never store plaintext Meta CAPI token inside unencrypted settings
      const domainSettings = nextSettings.domainSettings as Record<string, unknown> | undefined;
      if (domainSettings && typeof domainSettings.metaCapiAccessToken === "string" && domainSettings.metaCapiAccessToken.trim() && !domainSettings.metaCapiAccessToken.startsWith("v1:")) {
        domainSettings.metaCapiAccessTokenEncrypted = this.crypto.encryptJson({
          token: domainSettings.metaCapiAccessToken.trim(),
        });
        delete domainSettings.metaCapiAccessToken;
      }

      const [updated] = await tx
        .update(stores)
        .set({ settings: nextSettings })
        .where(eq(stores.id, store.id))
        .returning();

      return { success: true, settings: updated.settings };
    });
  }

  // --- TEAM, ROLES & PERMISSIONS ---

  @Get("team")
  @RequirePermissions("team:read")
  async listTeam(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withPlatformScope(async (tx) => {
      const members = await tx
        .select({
          member: workspaceMembers,
          user: users,
          role: roles,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
        .where(eq(workspaceMembers.workspaceId, tenant.workspaceId));

      const wsRoles = await tx
        .select()
        .from(roles)
        .where(eq(roles.workspaceId, tenant.workspaceId));

      const memberStores = await tx
        .select()
        .from(storeMembers)
        .where(eq(storeMembers.workspaceId, tenant.workspaceId));
      const storeIdsByMember = new Map<string, string[]>();
      for (const sm of memberStores) {
        storeIdsByMember.set(sm.workspaceMemberId, [...(storeIdsByMember.get(sm.workspaceMemberId) || []), sm.storeId]);
      }

      return {
        success: true,
        permissions: PERMISSIONS,
        roles: wsRoles,
        users: members.map((m) => ({
          id: m.member.id,
          userId: m.user.id,
          name: m.user.name,
          email: m.user.email,
          role: m.role.slug === "owner" ? "Owner" : m.role.name,
          roleSlug: m.role.slug,
          roleId: m.role.id,
          permissions: m.role.permissions,
          storeIds: storeIdsByMember.get(m.member.id) || [],
          status: m.member.status === "active" ? "Active" : "Disabled",
          lastLoginAt: m.user.lastLoginAt,
          createdAt: m.member.createdAt,
        })),
      };
    });
  }

  @Get("team/roles")
  @RequirePermissions("team:read")
  async listRoles(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const list = await tx.select().from(roles).where(eq(roles.workspaceId, tenant.workspaceId));
      return { success: true, permissions: PERMISSIONS, roles: list };
    });
  }

  @Post("team/roles")
  @RequirePermissions("team:manage")
  async createCustomRole(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateRoleSchema.parse(rawBody);
    const cleanPerms = normalizePermissions(input.permissions);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [created] = await tx
        .insert(roles)
        .values({
          workspaceId: tenant.workspaceId,
          slug: `custom_${toSlug(input.name)}_${Date.now().toString(36).slice(-3)}`,
          name: input.name,
          isSystem: false,
          permissions: cleanPerms,
        })
        .returning();
      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "role.created",
          entityType: "role",
          entityId: created.id,
          newValue: { name: created.name, permissions: cleanPerms },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );
      return { success: true, role: created };
    });
  }

  @Patch("team/roles/:roleId")
  @RequirePermissions("team:manage")
  async updateCustomRole(
    @CurrentTenant() tenant: TenantContext,
    @Param("roleId") roleId: string,
    @Body() body: { name?: string; permissions?: string[] },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.id, roleId), eq(roles.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Role not found.");
      if (existing.slug === "owner" || existing.slug === "super_admin") {
        throw new BadRequestException("Owner permissions cannot be modified.");
      }
      const nextPerms = Array.isArray(body.permissions) ? normalizePermissions(body.permissions) : existing.permissions;
      const [updated] = await tx
        .update(roles)
        .set({
          ...(body.name && !existing.isSystem ? { name: body.name.trim().slice(0, 60) } : {}),
          permissions: nextPerms,
          updatedAt: new Date(),
        })
        .where(eq(roles.id, roleId))
        .returning();
      return { success: true, role: updated };
    });
  }

  @Delete("team/roles/:roleId")
  @RequirePermissions("team:manage")
  async deleteCustomRole(@CurrentTenant() tenant: TenantContext, @Param("roleId") roleId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.id, roleId), eq(roles.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Role not found.");
      if (existing.isSystem) throw new BadRequestException("System roles cannot be deleted.");
      const assigned = await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.roleId, roleId))
        .limit(1);
      if (assigned.length) {
        throw new BadRequestException("Reassign team members before deleting this role.");
      }
      await tx.delete(roles).where(eq(roles.id, roleId));
      return { success: true, deleted: true };
    });
  }

  // --- TEAM EMAIL INVITATIONS ---

  @Get("team/invitations")
  @RequirePermissions("team:read")
  async listInvitations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select({
          invite: workspaceInvitations,
          roleName: roles.name,
        })
        .from(workspaceInvitations)
        .innerJoin(roles, eq(workspaceInvitations.roleId, roles.id))
        .where(eq(workspaceInvitations.workspaceId, tenant.workspaceId))
        .orderBy(desc(workspaceInvitations.createdAt))
        .limit(50);

      return {
        success: true,
        invitations: rows.map((r) => ({
          id: r.invite.id,
          email: r.invite.email,
          name: r.invite.name,
          roleId: r.invite.roleId,
          roleName: r.roleName,
          storeIds: r.invite.storeIds,
          permissions: r.invite.permissions,
          status:
            r.invite.status === "pending" && r.invite.expiresAt.getTime() < Date.now()
              ? "expired"
              : r.invite.status,
          expiresAt: r.invite.expiresAt,
          acceptedAt: r.invite.acceptedAt,
          createdAt: r.invite.createdAt,
        })),
      };
    });
  }

  @Post("team/invitations")
  @RequirePermissions("team:manage")
  async createInvitation(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      email?: string;
      name?: string;
      roleSlug?: string;
      roleId?: string;
      storeIds?: string[];
      permissions?: string[];
    },
  ) {
    const email = String(body.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) throw new BadRequestException("Valid email is required.");
    const env = getEnv();

    return this.dbService.withPlatformScope(async (tx) => {
      let roleRow;
      if (body.roleId) {
        [roleRow] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.id, body.roleId), eq(roles.workspaceId, tenant.workspaceId)))
          .limit(1);
      }
      if (!roleRow) {
        const targetSlug = String(body.roleSlug || "staff").toLowerCase();
        [roleRow] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, targetSlug)))
          .limit(1);
      }
      if (!roleRow) {
        [roleRow] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, "staff")))
          .limit(1);
      }
      if (!roleRow) throw new BadRequestException("Role not found.");
      if (
        (roleRow.slug === "owner" || roleRow.slug === "super_admin") &&
        tenant.roleSlug !== "owner" &&
        !tenant.isPlatformSuperAdmin
      ) {
        throw new ForbiddenException("Only workspace owners can invite another owner.");
      }

      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);
      const currentMembers = await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, tenant.workspaceId),
            eq(workspaceMembers.status, "active"),
          ),
        );
      if (sub && currentMembers.length >= sub.maxMembers) {
        throw new BadRequestException(
          `Your current plan allows up to ${sub.maxMembers} active team members.`,
        );
      }

      let validStoreIds: string[] = [];
      if (Array.isArray(body.storeIds) && body.storeIds.length > 0) {
        const wsStores = await tx
          .select({ id: stores.id })
          .from(stores)
          .where(
            and(
              eq(stores.workspaceId, tenant.workspaceId),
              inArray(stores.id, body.storeIds),
            ),
          );
        validStoreIds = wsStores.map((s) => s.id);
        for (const sid of validStoreIds) {
          assertStoreAllowed(tenant, sid);
        }
      }

      const { raw, hash } = this.crypto.generateToken(24);
      const expiresAt = new Date(Date.now() + 7 * 86400 * 1000);
      const [created] = await tx
        .insert(workspaceInvitations)
        .values({
          workspaceId: tenant.workspaceId,
          email,
          name: String(body.name || "").trim().slice(0, 100),
          roleId: roleRow.id,
          storeIds: validStoreIds,
          permissions: Array.isArray(body.permissions) ? normalizePermissions(body.permissions) : [],
          tokenHash: hash,
          status: "pending",
          invitedBy: tenant.userId,
          expiresAt,
        })
        .returning();

      const inviteUrl = `${env.APP_BASE_URL.replace(/\/$/, "")}/invite/${raw}`;

      await this.queues.safeEnqueue(this.queues.notifications, "team-invitation-email", {
        template: "team_invitation",
        workspaceId: tenant.workspaceId,
        workspaceName: tenant.workspaceName,
        inviteUrl,
        roleName: roleRow.name,
        to: email,
        subject: `You are invited to join ${tenant.workspaceName} on CommerceOS`,
        text: `Open this link to accept your invitation (expires in 7 days): ${inviteUrl}`,
      });

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "team.invited",
          entityType: "workspace_invitation",
          entityId: created.id,
          newValue: { email, role: roleRow.slug, storeIds: created.storeIds },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        invitation: {
          id: created.id,
          email: created.email,
          name: created.name,
          roleName: roleRow.name,
          status: created.status,
          expiresAt: created.expiresAt,
          inviteUrl,
        },
      };
    });
  }

  @Delete("team/invitations/:id")
  @RequirePermissions("team:manage")
  async revokeInvitation(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx
        .update(workspaceInvitations)
        .set({ status: "revoked" })
        .where(and(eq(workspaceInvitations.id, id), eq(workspaceInvitations.workspaceId, tenant.workspaceId)));
      return { success: true, revoked: true };
    });
  }

  @Post("team")
  @RequirePermissions("team:manage")
  async createMember(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = InviteMemberSchema.parse(rawBody);
    const email = input.email.toLowerCase();

    return this.dbService.withPlatformScope(async (tx) => {
      let [user] = await tx.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user) {
        [user] = await tx
          .insert(users)
          .values({
            email,
            name: input.name,
            passwordHash: this.crypto.hashPassword(input.password),
            status: "active",
          })
          .returning();
      }

      const existingMember = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, tenant.workspaceId),
            eq(workspaceMembers.userId, user.id),
          ),
        )
        .limit(1);
      if (existingMember.length) {
        throw new ConflictException("User is already a member of this workspace.");
      }

      const targetSlug = (input.roleSlug || input.role || "staff").toLowerCase();
      let [role] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, targetSlug)))
        .limit(1);

      if (!role) {
        [role] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, "staff")))
          .limit(1);
      }

      // If custom permissions were passed inline, create or update a member-scoped custom role
      if (input.permissions && input.permissions.length && role.slug !== "owner") {
        const customSlug = `member_${user.id.slice(0, 8)}`;
        const cleanPerms = normalizePermissions(input.permissions);
        const [existingCustom] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, customSlug)))
          .limit(1);
        if (existingCustom) {
          [role] = await tx
            .update(roles)
            .set({ permissions: cleanPerms })
            .where(eq(roles.id, existingCustom.id))
            .returning();
        } else {
          [role] = await tx
            .insert(roles)
            .values({
              workspaceId: tenant.workspaceId,
              slug: customSlug,
              name: `${input.name} (Custom)`,
              isSystem: false,
              permissions: cleanPerms,
            })
            .returning();
        }
      }

      const [member] = await tx
        .insert(workspaceMembers)
        .values({
          workspaceId: tenant.workspaceId,
          userId: user.id,
          roleId: role.id,
          status: "active",
          invitedBy: tenant.userId,
        })
        .returning();

      if (input.storeIds?.length) {
        await tx.insert(storeMembers).values(
          input.storeIds.map((storeId) => ({
            workspaceId: tenant.workspaceId,
            storeId,
            workspaceMemberId: member.id,
          })),
        );
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "team.member_added",
          entityType: "workspace_member",
          entityId: member.id,
          newValue: { email, roleSlug: role.slug },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        user: {
          id: member.id,
          userId: user.id,
          name: user.name,
          email: user.email,
          role: role.slug === "owner" ? "Owner" : role.name,
          permissions: role.permissions,
          status: "Active",
        },
      };
    });
  }

  @Patch("team/:memberId")
  @RequirePermissions("team:manage")
  async updateMember(
    @CurrentTenant() tenant: TenantContext,
    @Param("memberId") memberId: string,
    @Body()
    body: {
      status?: string;
      roleSlug?: string;
      role?: string;
      permissions?: string[];
      storeIds?: string[];
      password?: string;
      name?: string;
    },
  ) {
    return this.dbService.withPlatformScope(async (tx) => {
      // Support matching either workspace_members.id OR users.id (legacy UI sends userId)
      const [member] = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.id, memberId),
            eq(workspaceMembers.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1)
        .then(async (rows) => {
          if (rows.length) return rows;
          return tx
            .select()
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.userId, memberId),
                eq(workspaceMembers.workspaceId, tenant.workspaceId),
              ),
            )
            .limit(1);
        });

      if (!member) throw new BadRequestException("Team member not found.");

      const [currentMemberRole] = await tx
        .select()
        .from(roles)
        .where(eq(roles.id, member.roleId))
        .limit(1);

      const memberPatch: Partial<typeof workspaceMembers.$inferInsert> = {};

      if (body.status) {
        const nextStatus = body.status.toLowerCase() === "disabled" ? "disabled" : "active";
        if (nextStatus === "disabled" && currentMemberRole?.slug === "owner") {
          const activeOwners = await tx
            .select({ id: workspaceMembers.id })
            .from(workspaceMembers)
            .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
            .where(
              and(
                eq(workspaceMembers.workspaceId, tenant.workspaceId),
                eq(workspaceMembers.status, "active"),
                eq(roles.slug, "owner"),
              ),
            );
          if (activeOwners.length <= 1) {
            throw new BadRequestException("Cannot disable the last active owner of the workspace.");
          }
        }
        memberPatch.status = nextStatus;

        // Scope session revocation strictly to sessions active in THIS workspace (never cross-workspace!)
        if (nextStatus === "disabled") {
          await tx
            .update(sessions)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(sessions.userId, member.userId),
                eq(sessions.activeWorkspaceId, tenant.workspaceId),
                isNull(sessions.revokedAt),
              ),
            );
        }
      }

      // Role & custom permissions update (BUG-07 fix)
      const requestedRoleSlug = (body.roleSlug || body.role || "").trim().toLowerCase();
      if (requestedRoleSlug || Array.isArray(body.permissions)) {
        if (
          (requestedRoleSlug === "owner" || requestedRoleSlug === "super_admin") &&
          tenant.roleSlug !== "owner" &&
          !tenant.isPlatformSuperAdmin
        ) {
          throw new ForbiddenException("Only workspace owners can assign the owner role.");
        }

        let nextRoleId = member.roleId;

        if (requestedRoleSlug) {
          const [matchedRole] = await tx
            .select()
            .from(roles)
            .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, requestedRoleSlug)))
            .limit(1);
          if (matchedRole) nextRoleId = matchedRole.id;
        }

        if (Array.isArray(body.permissions) && requestedRoleSlug !== "owner") {
          const cleanPerms = normalizePermissions(body.permissions);
          const customSlug = `member_${member.userId.slice(0, 8)}`;
          const [existingCustom] = await tx
            .select()
            .from(roles)
            .where(and(eq(roles.workspaceId, tenant.workspaceId), eq(roles.slug, customSlug)))
            .limit(1);

          if (existingCustom) {
            await tx
              .update(roles)
              .set({ permissions: cleanPerms })
              .where(eq(roles.id, existingCustom.id));
            nextRoleId = existingCustom.id;
          } else {
            const [uRow] = await tx.select().from(users).where(eq(users.id, member.userId)).limit(1);
            const [createdCustom] = await tx
              .insert(roles)
              .values({
                workspaceId: tenant.workspaceId,
                slug: customSlug,
                name: `${uRow?.name || "Member"} (Custom)`,
                isSystem: false,
                permissions: cleanPerms,
              })
              .returning();
            nextRoleId = createdCustom.id;
          }
        }

        memberPatch.roleId = nextRoleId;
      }

      if (Object.keys(memberPatch).length > 0) {
        await tx
          .update(workspaceMembers)
          .set(memberPatch)
          .where(eq(workspaceMembers.id, member.id));
      }

      // Store scoping update (validate all storeIds belong to this workspace before replacing)
      if (Array.isArray(body.storeIds)) {
        let validStoreIds: string[] = [];
        if (body.storeIds.length > 0) {
          const wsStores = await tx
            .select({ id: stores.id })
            .from(stores)
            .where(and(eq(stores.workspaceId, tenant.workspaceId), inArray(stores.id, body.storeIds)));
          validStoreIds = wsStores.map((s) => s.id);
          for (const sid of validStoreIds) {
            assertStoreAllowed(tenant, sid);
          }
        }
        await tx.delete(storeMembers).where(eq(storeMembers.workspaceMemberId, member.id));
        if (validStoreIds.length > 0) {
          await tx.insert(storeMembers).values(
            validStoreIds.map((storeId) => ({
              workspaceId: tenant.workspaceId,
              storeId,
              workspaceMemberId: member.id,
            })),
          );
        }
      }

      // SECURITY (SEC-04): Workspace admins must NOT overwrite another user's global password or profile
      // across workspaces. Users manage their own password via /security/change-password or /auth/forgot-password.

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "team.member_updated",
          entityType: "workspace_member",
          entityId: member.id,
          newValue: {
            status: memberPatch.status,
            roleSlug: requestedRoleSlug || undefined,
            permissionsCount: Array.isArray(body.permissions) ? body.permissions.length : undefined,
            storeIds: body.storeIds,
          },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true };
    });
  }

  @Delete("team/:memberId")
  @RequirePermissions("team:manage")
  async removeMember(
    @CurrentTenant() tenant: TenantContext,
    @Param("memberId") memberId: string,
  ) {
    return this.dbService.withPlatformScope(async (tx) => {
      const [member] = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.id, memberId),
            eq(workspaceMembers.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1)
        .then(async (rows) => {
          if (rows.length) return rows;
          return tx
            .select()
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.userId, memberId),
                eq(workspaceMembers.workspaceId, tenant.workspaceId),
              ),
            )
            .limit(1);
        });
      if (!member) throw new BadRequestException("Member not found.");
      if (member.userId === tenant.userId) {
        throw new BadRequestException("You cannot remove yourself from the workspace.");
      }

      const [memberRole] = await tx.select().from(roles).where(eq(roles.id, member.roleId)).limit(1);
      if (memberRole?.slug === "owner") {
        const activeOwners = await tx
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
          .where(
            and(
              eq(workspaceMembers.workspaceId, tenant.workspaceId),
              eq(workspaceMembers.status, "active"),
              eq(roles.slug, "owner"),
            ),
          );
        if (activeOwners.length <= 1) {
          throw new BadRequestException("Cannot remove the last active owner of the workspace.");
        }
      }

      await tx.delete(workspaceMembers).where(eq(workspaceMembers.id, member.id));
      // Scope session revocation strictly to sessions active in THIS workspace
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(sessions.userId, member.userId),
            eq(sessions.activeWorkspaceId, tenant.workspaceId),
            isNull(sessions.revokedAt),
          ),
        );
      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "team.member_removed",
          entityType: "workspace_member",
          entityId: member.id,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );
      return { success: true, deleted: true };
    });
  }

  // --- SCOPED API KEYS (Headless / Custom Storefronts) ---

  @Get("api-keys")
  @RequirePermissions("integrations:read")
  async listApiKeys(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const storeFilter = tenant.storeId
        ? or(eq(apiKeys.storeId, tenant.storeId), isNull(apiKeys.storeId))
        : tenant.allowedStoreIds
          ? inArray(apiKeys.storeId, tenant.allowedStoreIds)
          : undefined;
      const rows = await tx
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          storeId: apiKeys.storeId,
          scopes: apiKeys.scopes,
          lastUsedAt: apiKeys.lastUsedAt,
          expiresAt: apiKeys.expiresAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .where(and(eq(apiKeys.workspaceId, tenant.workspaceId), isNull(apiKeys.revokedAt), storeFilter))
        .orderBy(desc(apiKeys.createdAt));
      return { success: true, apiKeys: rows };
    });
  }

  @Post("api-keys")
  @RequirePermissions("integrations:manage")
  async createApiKey(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateApiKeySchema.parse(rawBody);
    const requestedScopes = normalizePermissions(input.scopes);

    // Prevent privilege escalation: caller can only grant scopes they already hold!
    for (const scope of requestedScopes) {
      if (
        !hasPermission(
          tenant.roleSlug,
          tenant.permissions,
          scope,
          tenant.isPlatformSuperAdmin,
        )
      ) {
        throw new ForbiddenException(
          `Cannot grant API key scope '${scope}' that your own role does not possess.`,
        );
      }
    }

    const targetStoreId = input.storeId !== undefined ? input.storeId : tenant.storeId;
    if (tenant.allowedStoreIds && !targetStoreId) {
      throw new ForbiddenException("Store-restricted members must scope API keys to an assigned store.");
    }
    if (targetStoreId) {
      assertStoreAllowed(tenant, targetStoreId);
    }

    const { raw } = this.crypto.generateToken(24);
    const fullKey = `cos_live_${raw}`;
    const keyHash = this.crypto.sha256(fullKey);
    const keyPrefix = fullKey.slice(0, 16);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (targetStoreId) {
        const [st] = await tx
          .select({ id: stores.id })
          .from(stores)
          .where(and(eq(stores.id, targetStoreId), eq(stores.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!st) throw new BadRequestException("Target store not found in this workspace.");
      }

      const [created] = await tx
        .insert(apiKeys)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: targetStoreId || null,
          name: input.name,
          keyPrefix,
          keyHash,
          scopes: requestedScopes,
          createdBy: tenant.userId,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: targetStoreId || null,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "api_key.created",
          entityType: "api_key",
          entityId: created.id,
          newValue: { name: created.name, keyPrefix: created.keyPrefix, scopes: created.scopes },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        apiKey: {
          id: created.id,
          name: created.name,
          keyPrefix: created.keyPrefix,
          secretKeyOnce: fullKey, // Displayed once, never stored in plaintext!
          scopes: created.scopes,
        },
      };
    });
  }

  @Delete("api-keys/:id")
  @RequirePermissions("integrations:manage")
  async revokeApiKey(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) return;
      if (existing.storeId) {
        assertStoreAllowed(tenant, existing.storeId);
      } else if (tenant.allowedStoreIds) {
        throw new ForbiddenException("Store-restricted members cannot revoke workspace-wide API keys.");
      }
      await tx
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, tenant.workspaceId)));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "api_key.revoked",
          entityType: "api_key",
          entityId: existing.id,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );
    });
    return { success: true, revoked: true };
  }

  // --- IMMUTABLE AUDIT LOGS ---

  @Get("audit-logs")
  @RequirePermissions("audit:read")
  async listAuditLogs(
    @CurrentTenant() tenant: TenantContext,
    @Query("entityType") entityTypeQ?: string,
    @Query("action") actionQ?: string,
    @Query("search") searchQ?: string,
    @Query("page") pageQ?: string,
    @Query("pageSize") pageSizeQ?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageQ || "1", 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(pageSizeQ || "30", 10) || 30));

    return this.dbService.withPlatformScope(async (tx) => {
      const eType = String(entityTypeQ || "").trim().toLowerCase();
      const actFilter = String(actionQ || "").trim().toLowerCase();
      const q = String(searchQ || "").trim().toLowerCase();
      const qPattern = q ? `%${q}%` : "";

      const storeCond = tenant.allowedStoreIds
        ? tenant.allowedStoreIds.length > 0
          ? or(inArray(auditLogs.storeId, tenant.allowedStoreIds), isNull(auditLogs.storeId))
          : isNull(auditLogs.storeId)
        : undefined;

      const conditions = [
        eq(auditLogs.workspaceId, tenant.workspaceId),
        storeCond,
        ...(eType && eType !== "all" ? [ilike(auditLogs.entityType, eType)] : []),
        ...(actFilter ? [ilike(auditLogs.action, `%${actFilter}%`)] : []),
        ...(q
          ? [
              sql`(
                ${auditLogs.action} ILIKE ${qPattern}
                OR ${auditLogs.entityType} ILIKE ${qPattern}
                OR ${auditLogs.entityId} ILIKE ${qPattern}
                OR COALESCE(${users.name}, '') ILIKE ${qPattern}
                OR COALESCE(${users.email}, '') ILIKE ${qPattern}
                OR COALESCE(${auditLogs.note}, '') ILIKE ${qPattern}
              )`,
            ]
          : []),
      ];

      const rows = await tx
        .select({
          log: auditLogs,
          actorName: users.name,
          actorEmail: users.email,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.actorId, users.id))
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt))
        .limit(400);

      const total = rows.length;
      const offset = (page - 1) * pageSize;
      const pageRows = rows.slice(offset, offset + pageSize).map((r) => ({
        ...r.log,
        actorName: r.actorName || "System",
        actorEmail: r.actorEmail || "",
      }));

      return {
        success: true,
        logs: pageRows,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: total ? Math.ceil(total / pageSize) : 0,
        },
      };
    });
  }

  // --- GLOBAL COMMAND PALETTE SEARCH (⌘K) ---

  @Get("search")
  async globalSearch(@CurrentTenant() tenant: TenantContext, @Query("q") qRaw?: string) {
    const q = String(qRaw || "").trim().toLowerCase();
    if (!q) {
      return { success: true, orders: [], products: [], customers: [] };
    }

    const canOrders = hasPermission(tenant.roleSlug, tenant.permissions, "orders:read", tenant.isPlatformSuperAdmin);
    const canProducts = hasPermission(tenant.roleSlug, tenant.permissions, "products:read", tenant.isPlatformSuperAdmin);
    const canCustomers = hasPermission(tenant.roleSlug, tenant.permissions, "customers:read", tenant.isPlatformSuperAdmin);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const varScope = buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant);
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);

      const [orderRows, prodRows, varRows, custRows] = await Promise.all([
        canOrders
          ? tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(200)
          : Promise.resolve([]),
        canProducts
          ? tx.select().from(products).where(prodScope).orderBy(desc(products.createdAt)).limit(200)
          : Promise.resolve([]),
        canProducts
          ? tx.select().from(productVariants).where(varScope).limit(400)
          : Promise.resolve([]),
        canCustomers
          ? tx.select().from(customers).where(custScope).orderBy(desc(customers.updatedAt)).limit(200)
          : Promise.resolve([]),
      ]);

      const matchingProdIdsFromVariant = new Set(
        varRows
          .filter(
            (v) =>
              v.sku.toLowerCase().includes(q) ||
              (v.barcode || "").toLowerCase().includes(q) ||
              v.title.toLowerCase().includes(q),
          )
          .map((v) => v.productId),
      );

      const matchedOrders = orderRows
        .filter((o) => {
          const snap = o.shippingSnapshot || {};
          return (
            o.orderNumber.toLowerCase().includes(q) ||
            (o.courierTrackingNumber || "").toLowerCase().includes(q) ||
            String(snap.fullName || "").toLowerCase().includes(q) ||
            String(snap.phone || "").toLowerCase().includes(q)
          );
        })
        .slice(0, 8)
        .map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          customer: o.shippingSnapshot?.fullName || "Customer",
          status: o.orderStatus,
          currencyCode: o.currencyCode,
          totalMinor: o.totalMinor,
        }));

      const matchedProducts = prodRows
        .filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.skuPrefix.toLowerCase().includes(q) ||
            p.brand.toLowerCase().includes(q) ||
            matchingProdIdsFromVariant.has(p.id),
        )
        .slice(0, 8)
        .map((p) => ({
          id: p.id,
          title: p.title,
          sku: p.skuPrefix,
          brand: p.brand,
          status: p.status,
        }));

      const matchedCustomers = custRows
        .filter(
          (c) =>
            c.fullName.toLowerCase().includes(q) ||
            (c.email || "").toLowerCase().includes(q) ||
            (c.phone || "").toLowerCase().includes(q),
        )
        .slice(0, 8)
        .map((c) => ({
          id: c.id,
          fullName: c.fullName,
          email: c.email,
          phone: c.phone,
          city: c.city,
        }));

      return {
        success: true,
        orders: matchedOrders,
        products: matchedProducts,
        customers: matchedCustomers,
      };
    });
  }

  /**
   * Live Brand Launchpad Onboarding Progress across Products, Branding, Couriers,
   * WhatsApp/SMS Automation, Loyalty/RMA, and First Order milestones.
   */
  @Get("workspaces/onboarding")
  @RequirePermissions("dashboard:read")
  async getOnboardingProgress(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const storeScopeOrders = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const storeScopeProducts = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);

      const [
        prodCountRows,
        orderCountRows,
        courierCountRows,
        msgCountRows,
        autoRuleCountRows,
        loyaltyRows,
        storeRows,
      ] = await Promise.all([
        tx.select({ c: sql<number>`count(*)::int` }).from(products).where(storeScopeProducts),
        tx.select({ c: sql<number>`count(*)::int` }).from(orders).where(storeScopeOrders),
        tx
          .select({ c: sql<number>`count(*)::int` })
          .from(courierAccounts)
          .where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
        tx
          .select({ c: sql<number>`count(*)::int` })
          .from(messagingAccounts)
          .where(eq(messagingAccounts.workspaceId, tenant.workspaceId)),
        tx
          .select({ c: sql<number>`count(*)::int` })
          .from(crmAutomationRules)
          .where(eq(crmAutomationRules.workspaceId, tenant.workspaceId)),
        tx
          .select({ id: loyaltyPrograms.id })
          .from(loyaltyPrograms)
          .where(eq(loyaltyPrograms.workspaceId, tenant.workspaceId))
          .limit(1),
        tx
          .select({
            id: stores.id,
            slug: stores.slug,
            domain: stores.domain,
            logoUrl: stores.logoUrl,
            settings: stores.settings,
          })
          .from(stores)
          .where(
            tenant.storeId
              ? and(eq(stores.workspaceId, tenant.workspaceId), eq(stores.id, tenant.storeId))
              : eq(stores.workspaceId, tenant.workspaceId),
          )
          .limit(1),
      ]);

      const activeStore = storeRows[0];
      const branding = ((activeStore?.settings || {}) as Record<string, any>).branding || {};
      const brandingConfigured = Boolean(
        activeStore?.domain ||
          activeStore?.logoUrl ||
          branding.tagline ||
          (branding.accentColor && String(branding.accentColor).toUpperCase() !== "#2447C5"),
      );

      const progress = computeOnboardingProgress({
        productsCount: Number(prodCountRows[0]?.c || 0),
        ordersCount: Number(orderCountRows[0]?.c || 0),
        couriersCount: Number(courierCountRows[0]?.c || 0),
        messagingReady:
          Number(msgCountRows[0]?.c || 0) > 0 || Number(autoRuleCountRows[0]?.c || 0) > 0,
        brandingConfigured,
        loyaltyConfigured: loyaltyRows.length > 0,
        storeSlug: activeStore?.slug || "",
      });

      return { success: true, ...progress };
    });
  }
}
