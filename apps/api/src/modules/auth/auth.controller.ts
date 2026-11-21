import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SYSTEM_ROLE_DEFAULTS, normalizePermissions } from "@commerce-os/shared";
import { getEnv } from "../../config/env";
import { DatabaseService } from "../../db";
import {
  financeAccounts,
  financeSettings,
  inventoryLocations,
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
import { CryptoService } from "../../common/crypto.service";
import { RedisService } from "../../common/redis.service";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute } from "../../common/decorators/permissions.decorator";
import { SESSION_COOKIE_NAME } from "../../common/guards/auth-tenant.guard";

const RegisterSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(200),
  password: z.string().min(10).max(128),
  workspaceName: z.string().trim().min(2).max(120),
  storeName: z.string().trim().min(2).max(120).optional(),
  currencyCode: z.string().trim().length(3).optional().default("USD"),
  countryCode: z.string().trim().length(2).optional().default("US"),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const SwitchContextSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  storeId: z.string().uuid().nullable().optional(),
});

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || `ws-${Date.now().toString(36)}`
  );
}

@Controller("api/v1/auth")
export class AuthController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  private setSessionCookie(reply: FastifyReply, rawToken: string, req: FastifyRequest) {
    const env = getEnv();
    const isHttps =
      req.headers["x-forwarded-proto"] === "https" ||
      req.protocol === "https" ||
      env.NODE_ENV === "production";

    reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/",
      maxAge: env.SESSION_TTL_HOURS * 3600,
      ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    });
  }

  @Post("register")
  @PublicRoute()
  async register(
    @Body() rawBody: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = String(req.headers["cf-connecting-ip"] || req.ip || "unknown");
    const limit = await this.redis.checkRateLimit("auth:register", ip, 10, 3600);
    if (!limit.allowed) {
      throw new HttpException("Too many registration attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = RegisterSchema.parse(rawBody);
    const email = input.email.toLowerCase();
    const currency = input.currencyCode.toUpperCase();
    const country = input.countryCode.toUpperCase();
    const env = getEnv();

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const existing = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      if (existing.length) {
        throw new ConflictException("An account with this email already exists.");
      }

      const [user] = await tx
        .insert(users)
        .values({
          email,
          name: input.name,
          passwordHash: this.crypto.hashPassword(input.password),
          status: "active",
          lastLoginAt: new Date(),
        })
        .returning();

      const baseSlug = slugify(input.workspaceName);
      const uniqueSlug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;

      const [workspace] = await tx
        .insert(workspaces)
        .values({
          name: input.workspaceName,
          slug: uniqueSlug,
          defaultCurrency: currency,
          planTier: "starter",
        })
        .returning();

      let ownerRoleId = "";
      for (const [slug, perms] of Object.entries(SYSTEM_ROLE_DEFAULTS)) {
        if (slug === "super_admin") continue;
        const [role] = await tx
          .insert(roles)
          .values({
            workspaceId: workspace.id,
            slug,
            name: slug.charAt(0).toUpperCase() + slug.slice(1),
            isSystem: true,
            permissions: [...perms],
          })
          .returning();
        if (slug === "owner") ownerRoleId = role.id;
      }

      await tx.insert(workspaceMembers).values({
        workspaceId: workspace.id,
        userId: user.id,
        roleId: ownerRoleId,
        status: "active",
      });

      await tx.insert(subscriptions).values({
        workspaceId: workspace.id,
        planCode: "starter",
        status: "trialing",
        maxStores: 3,
        maxMembers: 10,
        maxMonthlyOrders: 5000,
      });

      const [store] = await tx
        .insert(stores)
        .values({
          workspaceId: workspace.id,
          name: input.storeName || `${input.workspaceName} Store`,
          slug: "primary-store",
          platformType: "native",
          currencyCode: currency,
          countryCode: country,
        })
        .returning();

      await tx.insert(inventoryLocations).values({
        workspaceId: workspace.id,
        storeId: store.id,
        name: "Primary Warehouse",
        code: "MAIN",
        isDefault: true,
      });

      await tx.insert(financeAccounts).values([
        {
          workspaceId: workspace.id,
          slug: "operating_bank",
          name: "Operating Bank Account",
          kind: "bank",
          currencyCode: currency,
          sortOrder: 1,
        },
        {
          workspaceId: workspace.id,
          slug: "cod_receivables",
          name: "Courier / COD Wallet",
          kind: "courier_wallet",
          currencyCode: currency,
          sortOrder: 2,
        },
        {
          workspaceId: workspace.id,
          slug: "cash_on_hand",
          name: "Cash on Hand",
          kind: "cash",
          currencyCode: currency,
          sortOrder: 3,
        },
      ]);

      await tx.insert(financeSettings).values({ workspaceId: workspace.id });

      const { raw, hash } = this.crypto.generateToken(32);
      const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000);
      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash: hash,
        activeWorkspaceId: workspace.id,
        activeStoreId: store.id,
        ipAddress: ip,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
        expiresAt,
      });

      await this.audit.log(
        {
          workspaceId: workspace.id,
          storeId: store.id,
          actorId: user.id,
          actorRole: "owner",
          action: "workspace.registered",
          entityType: "workspace",
          entityId: workspace.id,
          newValue: { workspaceName: workspace.name, currency },
          ipAddress: ip,
        },
        tx,
      );

      return { rawToken: raw, user, workspace, store };
    });

    this.setSessionCookie(reply, result.rawToken, req);
    return {
      ok: true,
      success: true,
      user: {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        role: "Owner",
        roleSlug: "owner",
      },
      workspace: result.workspace,
      store: result.store,
    };
  }

  @Post("login")
  @PublicRoute()
  async login(
    @Body() rawBody: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = String(req.headers["cf-connecting-ip"] || req.ip || "unknown");
    const limit = await this.redis.checkRateLimit("auth:login", ip, 10, 900);
    if (!limit.allowed) {
      reply.header("Retry-After", String(limit.retryAfterSeconds));
      throw new HttpException(
        `Too many login attempts. Retry in ${Math.ceil(limit.retryAfterSeconds / 60)} minute(s).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const input = LoginSchema.parse(rawBody);
    const email = input.email.toLowerCase();
    const env = getEnv();

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user || user.status !== "active") {
        throw new UnauthorizedException("Invalid email or password.");
      }

      if (!this.crypto.verifyPassword(input.password, user.passwordHash)) {
        throw new UnauthorizedException("Invalid email or password.");
      }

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
            eq(workspaceMembers.userId, user.id),
            eq(workspaceMembers.status, "active"),
            eq(workspaces.status, "active"),
          ),
        );

      if (!memberships.length) {
        throw new UnauthorizedException("No active workspace membership found for this account.");
      }

      const primary = memberships[0];
      const [firstStore] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, primary.workspace.id), eq(stores.status, "active")))
        .limit(1);

      const { raw, hash } = this.crypto.generateToken(32);
      const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000);

      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash: hash,
        activeWorkspaceId: primary.workspace.id,
        activeStoreId: firstStore?.id || null,
        ipAddress: ip,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
        expiresAt,
      });

      await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));

      return { rawToken: raw, user, primary, firstStore };
    });

    this.setSessionCookie(reply, result.rawToken, req);
    return {
      ok: true,
      success: true,
      user: {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        role: result.primary.role.slug === "owner" ? "Owner" : result.primary.role.name,
        roleSlug: result.primary.role.slug,
        permissions: result.primary.role.permissions,
        status: "Active",
      },
      workspace: result.primary.workspace,
      store: result.firstStore || null,
    };
  }

  @Post("logout")
  @PublicRoute()
  async logout(
    @Req() req: FastifyRequest & { cookies?: Record<string, string | undefined> },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (rawCookie) {
      const tokenHash = this.crypto.sha256(rawCookie);
      await this.dbService.withPlatformScope(async (tx) => {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(eq(sessions.tokenHash, tokenHash));
      });
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return { ok: true, success: true };
  }

  @Get("me")
  async me(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withPlatformScope(async (tx) => {
      const allMemberships = await tx
        .select({
          workspace: workspaces,
          role: roles,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
        .where(
          and(
            eq(workspaceMembers.userId, tenant.userId),
            eq(workspaceMembers.status, "active"),
            eq(workspaces.status, "active"),
          ),
        );

      const wsStores = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, tenant.workspaceId), eq(stores.status, "active")));

      const visibleStores = tenant.allowedStoreIds
        ? wsStores.filter((s) => tenant.allowedStoreIds!.includes(s.id))
        : wsStores;

      const activeWorkspace = allMemberships.find((m) => m.workspace.id === tenant.workspaceId)?.workspace;

      return {
        authenticated: true,
        user: {
          id: tenant.userId,
          name: tenant.name,
          email: tenant.email,
          role: tenant.roleSlug === "owner" ? "Owner" : tenant.roleName,
          roleSlug: tenant.roleSlug,
          isPlatformSuperAdmin: tenant.isPlatformSuperAdmin,
          permissions: tenant.permissions,
          status: "Active",
        },
        activeWorkspace: activeWorkspace || {
          id: tenant.workspaceId,
          slug: tenant.workspaceSlug,
          name: tenant.workspaceName,
          defaultCurrency: tenant.defaultCurrency,
        },
        activeStore: visibleStores.find((s) => s.id === tenant.storeId) || null,
        workspaces: allMemberships.map((m) => ({
          id: m.workspace.id,
          name: m.workspace.name,
          slug: m.workspace.slug,
          logoUrl: m.workspace.logoUrl,
          defaultCurrency: m.workspace.defaultCurrency,
          planTier: m.workspace.planTier,
          featureFlags: m.workspace.featureFlags,
          roleSlug: m.role.slug,
          roleName: m.role.name,
        })),
        stores: visibleStores.map((s) => ({
          id: s.id,
          name: s.name,
          slug: s.slug,
          platformType: s.platformType,
          currencyCode: s.currencyCode,
          countryCode: s.countryCode,
          domain: s.domain,
          status: s.status,
        })),
      };
    });
  }

  @Post("switch-context")
  async switchContext(
    @CurrentTenant() tenant: TenantContext,
    @Body() rawBody: unknown,
  ) {
    const input = SwitchContextSchema.parse(rawBody);
    if (!tenant.sessionId) {
      throw new BadRequestException("Context switching requires a browser session.");
    }

    await this.dbService.withPlatformScope(async (tx) => {
      const nextWorkspaceId = input.workspaceId || tenant.workspaceId;
      const membership = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.userId, tenant.userId),
            eq(workspaceMembers.workspaceId, nextWorkspaceId),
            eq(workspaceMembers.status, "active"),
          ),
        )
        .limit(1);

      if (!membership.length) {
        throw new UnauthorizedException("You do not belong to the target workspace.");
      }

      await tx
        .update(sessions)
        .set({
          activeWorkspaceId: nextWorkspaceId,
          activeStoreId: input.storeId === undefined ? null : input.storeId,
        })
        .where(eq(sessions.id, tenant.sessionId!));
    });

    return { success: true };
  }

  @Get("invitations/:token")
  @PublicRoute()
  async inspectInvitation(@Param("token") token: string) {
    const tokenHash = this.crypto.sha256(String(token || "").trim());
    return this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select({
          invite: workspaceInvitations,
          workspace: workspaces,
          role: roles,
        })
        .from(workspaceInvitations)
        .innerJoin(workspaces, eq(workspaceInvitations.workspaceId, workspaces.id))
        .innerJoin(roles, eq(workspaceInvitations.roleId, roles.id))
        .where(eq(workspaceInvitations.tokenHash, tokenHash))
        .limit(1);

      if (!row) throw new BadRequestException("Invitation link is invalid.");
      const expired = row.invite.expiresAt.getTime() < Date.now();
      const [existingUser] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, row.invite.email.toLowerCase()))
        .limit(1);

      return {
        success: true,
        invitation: {
          id: row.invite.id,
          email: row.invite.email,
          name: row.invite.name,
          status: expired && row.invite.status === "pending" ? "expired" : row.invite.status,
          expiresAt: row.invite.expiresAt,
          workspaceName: row.workspace.name,
          roleName: row.role.name,
          requiresPassword: !existingUser,
        },
      };
    });
  }

  @Post("accept-invite")
  @PublicRoute()
  async acceptInvitation(
    @Body() body: { token?: string; name?: string; password?: string },
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const rawToken = String(body.token || "").trim();
    if (!rawToken) throw new BadRequestException("Invitation token is required.");
    const tokenHash = this.crypto.sha256(rawToken);
    const ip = String(req.headers["cf-connecting-ip"] || req.ip || "unknown");
    const env = getEnv();

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const [invite] = await tx
        .select()
        .from(workspaceInvitations)
        .where(eq(workspaceInvitations.tokenHash, tokenHash))
        .limit(1);

      if (!invite || invite.status !== "pending") {
        throw new BadRequestException("This invitation is no longer valid.");
      }
      if (invite.expiresAt.getTime() < Date.now()) {
        await tx
          .update(workspaceInvitations)
          .set({ status: "expired" })
          .where(eq(workspaceInvitations.id, invite.id));
        throw new BadRequestException("This invitation has expired.");
      }

      const email = invite.email.toLowerCase();
      let [user] = await tx.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user) {
        const pwd = String(body.password || "");
        if (pwd.length < 10) {
          throw new BadRequestException("Please choose a password of at least 10 characters.");
        }
        [user] = await tx
          .insert(users)
          .values({
            email,
            name: String(body.name || invite.name || email.split("@")[0]).trim().slice(0, 100),
            passwordHash: this.crypto.hashPassword(pwd),
            status: "active",
            lastLoginAt: new Date(),
          })
          .returning();
      } else {
        await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      }

      let roleIdToAssign = invite.roleId;
      if (Array.isArray(invite.permissions) && invite.permissions.length > 0) {
        const cleanPerms = normalizePermissions(invite.permissions);
        const customSlug = `member_${user.id.slice(0, 8)}`;
        const [existingCustom] = await tx
          .select()
          .from(roles)
          .where(and(eq(roles.workspaceId, invite.workspaceId), eq(roles.slug, customSlug)))
          .limit(1);
        if (existingCustom) {
          await tx.update(roles).set({ permissions: cleanPerms }).where(eq(roles.id, existingCustom.id));
          roleIdToAssign = existingCustom.id;
        } else {
          const [createdCustom] = await tx
            .insert(roles)
            .values({
              workspaceId: invite.workspaceId,
              slug: customSlug,
              name: `${user.name} (Custom)`,
              isSystem: false,
              permissions: cleanPerms,
            })
            .returning();
          roleIdToAssign = createdCustom.id;
        }
      }

      const existingMembership = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, invite.workspaceId),
            eq(workspaceMembers.userId, user.id),
          ),
        )
        .limit(1);

      let memberId = existingMembership[0]?.id;
      if (!memberId) {
        const [createdMember] = await tx
          .insert(workspaceMembers)
          .values({
            workspaceId: invite.workspaceId,
            userId: user.id,
            roleId: roleIdToAssign,
            status: "active",
            invitedBy: invite.invitedBy,
          })
          .returning();
        memberId = createdMember.id;
      }

      if (Array.isArray(invite.storeIds) && invite.storeIds.length > 0) {
        await tx.delete(storeMembers).where(eq(storeMembers.workspaceMemberId, memberId));
        await tx.insert(storeMembers).values(
          invite.storeIds.map((storeId) => ({
            workspaceId: invite.workspaceId,
            storeId,
            workspaceMemberId: memberId!,
          })),
        );
      }

      await tx
        .update(workspaceInvitations)
        .set({ status: "accepted", acceptedAt: new Date() })
        .where(eq(workspaceInvitations.id, invite.id));

      const firstStoreId = Array.isArray(invite.storeIds) && invite.storeIds.length === 1 ? invite.storeIds[0] : null;
      const { raw, hash } = this.crypto.generateToken(32);
      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash: hash,
        activeWorkspaceId: invite.workspaceId,
        activeStoreId: firstStoreId,
        ipAddress: ip,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
        expiresAt: new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000),
      });

      await this.audit.log(
        {
          workspaceId: invite.workspaceId,
          actorId: user.id,
          actorRole: "member",
          action: "team.invite_accepted",
          entityType: "workspace_invitation",
          entityId: invite.id,
          newValue: { email },
          ipAddress: ip,
        },
        tx,
      );

      return { rawToken: raw, user };
    });

    this.setSessionCookie(reply, result.rawToken, req);
    return { success: true, user: { id: result.user.id, email: result.user.email, name: result.user.name } };
  }
}
