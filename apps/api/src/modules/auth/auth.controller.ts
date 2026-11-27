import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SYSTEM_ROLE_DEFAULTS, normalizePermissions } from "@commerce-os/shared";
import { getEnv } from "../../config/env";
import { DatabaseService } from "../../db";
import {
  authChallenges,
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
import { QueuesService } from "../../common/queues.service";
import { consumeRecoveryCode, verifyTotpCodeWithStep } from "../../common/totp";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute } from "../../common/decorators/permissions.decorator";
import { SESSION_COOKIE_NAME } from "../../common/guards/auth-tenant.guard";

const RegisterSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters.").max(100),
  email: z.string().trim().email("Enter a valid email address.").max(200),
  password: z.string().min(10, "Password must be at least 10 characters.").max(128),
  workspaceName: z.string().trim().min(2, "Workspace name must be at least 2 characters.").max(120),
  storeName: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().min(2, "Store name must be at least 2 characters.").max(120).optional(),
  ),
  currencyCode: z.string().trim().length(3).optional().default("USD"),
  countryCode: z.string().trim().length(2).optional().default("US"),
});

const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(256),
});

const VerifyTwoFactorLoginSchema = z.object({
  challengeToken: z.string().trim().min(16).max(256),
  code: z.string().trim().min(6).max(32),
});

const ForgotPasswordSchema = z.object({
  email: z.string().trim().email().max(200),
});

const ResetPasswordSchema = z.object({
  token: z.string().trim().min(16).max(256),
  newPassword: z.string().min(10).max(128),
});

const SwitchContextSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  storeId: z.string().uuid().nullable().optional(),
});

const AcceptInviteSchema = z.object({
  token: z.string().trim().min(8).max(256),
  name: z.string().trim().max(100).optional(),
  password: z.string().max(128).optional(),
  totpCode: z.string().trim().max(32).optional(),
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
    private readonly queues: QueuesService,
  ) {}

  private buildCookieOptions(req: FastifyRequest) {
    const env = getEnv();
    const isHttps =
      req.headers["x-forwarded-proto"] === "https" ||
      req.protocol === "https" ||
      (env.NODE_ENV === "production" && env.APP_BASE_URL.startsWith("https://"));
    return {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: isHttps,
      path: "/",
      ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    };
  }

  private setSessionCookie(reply: FastifyReply, rawToken: string, req: FastifyRequest) {
    const env = getEnv();
    reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
      ...this.buildCookieOptions(req),
      maxAge: env.SESSION_TTL_HOURS * 3600,
    });
  }

  private getClientIp(req: FastifyRequest): string {
    return req.ip || "unknown";
  }

  @Post("register")
  @PublicRoute()
  async register(
    @Body() rawBody: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = this.getClientIp(req);
    const limit = await this.redis.checkRateLimit("auth:register", ip, 10, 3600);
    if (!limit.allowed) {
      throw new HttpException("Too many registration attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = RegisterSchema.parse(rawBody);
    const email = input.email.toLowerCase();
    const currency = input.currencyCode.toUpperCase();
    const country = input.countryCode.toUpperCase();
    const env = getEnv();
    const passwordHash = await this.crypto.hashPasswordAsync(input.password);

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const existing = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);
      if (existing.length) {
        throw new ConflictException("An account with this email already exists.");
      }

      const [user] = await tx
        .insert(users)
        .values({
          email,
          name: input.name,
          passwordHash,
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
    const ip = this.getClientIp(req);
    const ipLimit = await this.redis.checkRateLimit("auth:login:ip", ip, 15, 900);
    if (!ipLimit.allowed) {
      reply.header("Retry-After", String(ipLimit.retryAfterSeconds));
      throw new HttpException(
        `Too many login attempts. Retry in ${Math.ceil(ipLimit.retryAfterSeconds / 60)} minute(s).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const input = LoginSchema.parse(rawBody);
    const email = input.email.toLowerCase();

    const emailLimit = await this.redis.checkRateLimit("auth:login:email", email, 10, 900);
    if (!emailLimit.allowed) {
      reply.header("Retry-After", String(emailLimit.retryAfterSeconds));
      throw new HttpException(
        `Too many login attempts for this account. Retry in ${Math.ceil(emailLimit.retryAfterSeconds / 60)} minute(s).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const env = getEnv();

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);
      if (!user || user.status !== "active") {
        throw new UnauthorizedException("Invalid email or password.");
      }

      const passwordValid = await this.crypto.verifyPasswordAsync(input.password, user.passwordHash);
      if (!passwordValid) {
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

      // CRITICAL SECURITY CONTROL: Never issue a session cookie before 2FA verification!
      if (user.twoFactorEnabled && user.totpSecretEncrypted) {
        const { raw: challengeToken, hash: tokenHash } = this.crypto.generateToken(32);
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

        await tx
          .update(authChallenges)
          .set({ consumedAt: new Date() })
          .where(
            and(
              eq(authChallenges.userId, user.id),
              eq(authChallenges.purpose, "mfa_login"),
              isNull(authChallenges.consumedAt),
            ),
          );

        await tx.insert(authChallenges).values({
          userId: user.id,
          purpose: "mfa_login",
          tokenHash,
          attempts: 0,
          maxAttempts: 5,
          ipAddress: ip,
          expiresAt,
        });

        await this.audit.log(
          {
            workspaceId: primary.workspace.id,
            actorId: user.id,
            actorRole: primary.role.slug,
            action: "auth.login_mfa_challenged",
            entityType: "user",
            entityId: user.id,
            ipAddress: ip,
          },
          tx,
        );

        return {
          requires2fa: true as const,
          challengeToken,
          expiresInSeconds: 300,
        };
      }

      const memberStoreRows = await tx
        .select()
        .from(storeMembers)
        .where(eq(storeMembers.workspaceMemberId, primary.member.id));
      const allowedIds =
        memberStoreRows.length > 0 && primary.role.slug !== "owner" && !user.isPlatformSuperAdmin
          ? memberStoreRows.map((s) => s.storeId)
          : null;

      const wsStores = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, primary.workspace.id), eq(stores.status, "active")));
      const firstStore = allowedIds
        ? wsStores.find((s) => allowedIds.includes(s.id)) || null
        : wsStores[0] || null;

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

      await this.audit.log(
        {
          workspaceId: primary.workspace.id,
          storeId: firstStore?.id || null,
          actorId: user.id,
          actorRole: primary.role.slug,
          action: "auth.login_success",
          entityType: "user",
          entityId: user.id,
          ipAddress: ip,
        },
        tx,
      );

      return { requires2fa: false as const, rawToken: raw, user, primary, firstStore };
    });

    if (result.requires2fa) {
      return {
        ok: true,
        success: true,
        requires2fa: true,
        challengeToken: result.challengeToken,
        expiresInSeconds: result.expiresInSeconds,
      };
    }

    this.setSessionCookie(reply, result.rawToken, req);
    return {
      ok: true,
      success: true,
      requires2fa: false,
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

  /**
   * Completes the 2FA login challenge using a 6-digit TOTP code (with replay step guard)
   * or a single-use recovery code, and only then issues the authenticated session cookie.
   */
  @Post("2fa/verify")
  @PublicRoute()
  async verifyTwoFactorLogin(
    @Body() rawBody: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = this.getClientIp(req);
    const limit = await this.redis.checkRateLimit("auth:2fa:verify", ip, 10, 900);
    if (!limit.allowed) {
      reply.header("Retry-After", String(limit.retryAfterSeconds));
      throw new HttpException("Too many 2FA attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = VerifyTwoFactorLoginSchema.parse(rawBody);
    const tokenHash = this.crypto.sha256(input.challengeToken);
    const env = getEnv();

    const result = await this.dbService.withPlatformScope(async (tx) => {
      const [challenge] = await tx
        .select()
        .from(authChallenges)
        .where(
          and(
            eq(authChallenges.tokenHash, tokenHash),
            eq(authChallenges.purpose, "mfa_login"),
            isNull(authChallenges.consumedAt),
          ),
        )
        .limit(1);

      if (!challenge || challenge.expiresAt.getTime() < Date.now()) {
        throw new UnauthorizedException("2FA challenge expired or invalid. Please sign in again.");
      }
      if (challenge.attempts >= challenge.maxAttempts) {
        await tx
          .update(authChallenges)
          .set({ consumedAt: new Date() })
          .where(eq(authChallenges.id, challenge.id));
        throw new UnauthorizedException("Maximum 2FA verification attempts exceeded. Please sign in again.");
      }

      const [user] = await tx.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
      if (!user || user.status !== "active" || !user.twoFactorEnabled || !user.totpSecretEncrypted) {
        throw new UnauthorizedException("Account 2FA state is invalid.");
      }

      const { secret } = this.crypto.decryptJson<{ secret: string }>(user.totpSecretEncrypted);
      const matchedStep = verifyTotpCodeWithStep(
        secret,
        input.code,
        Math.floor(Date.now() / 1000),
        user.totpLastUsedStep,
      );

      let usedRecovery = false;
      let remainingRecoveryHashes = user.twoFactorRecoveryCodesHash || [];

      if (matchedStep === null) {
        const recovery = consumeRecoveryCode(input.code, user.twoFactorRecoveryCodesHash);
        if (!recovery.matched) {
          const nextAttempts = challenge.attempts + 1;
          await tx
            .update(authChallenges)
            .set({
              attempts: nextAttempts,
              ...(nextAttempts >= challenge.maxAttempts ? { consumedAt: new Date() } : {}),
            })
            .where(eq(authChallenges.id, challenge.id));
          throw new UnauthorizedException("Invalid 2FA authenticator or recovery code.");
        }
        usedRecovery = true;
        remainingRecoveryHashes = recovery.remainingHashes;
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
        throw new UnauthorizedException("No active workspace membership found.");
      }

      const primary = memberships[0];
      const memberStoreRows = await tx
        .select()
        .from(storeMembers)
        .where(eq(storeMembers.workspaceMemberId, primary.member.id));
      const allowedIds =
        memberStoreRows.length > 0 && primary.role.slug !== "owner" && !user.isPlatformSuperAdmin
          ? memberStoreRows.map((s) => s.storeId)
          : null;

      const wsStores = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, primary.workspace.id), eq(stores.status, "active")));
      const firstStore = allowedIds
        ? wsStores.find((s) => allowedIds.includes(s.id)) || null
        : wsStores[0] || null;

      await tx
        .update(authChallenges)
        .set({ consumedAt: new Date() })
        .where(eq(authChallenges.id, challenge.id));

      await tx
        .update(users)
        .set({
          lastLoginAt: new Date(),
          ...(matchedStep !== null ? { totpLastUsedStep: matchedStep } : {}),
          ...(usedRecovery ? { twoFactorRecoveryCodesHash: remainingRecoveryHashes } : {}),
        })
        .where(eq(users.id, user.id));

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

      await this.audit.log(
        {
          workspaceId: primary.workspace.id,
          storeId: firstStore?.id || null,
          actorId: user.id,
          actorRole: primary.role.slug,
          action: usedRecovery ? "auth.login_2fa_recovery_used" : "auth.login_2fa_verified",
          entityType: "user",
          entityId: user.id,
          newValue: usedRecovery ? { remainingRecoveryCodes: remainingRecoveryHashes.length } : undefined,
          ipAddress: ip,
        },
        tx,
      );

      return {
        rawToken: raw,
        user,
        primary,
        firstStore,
        usedRecovery,
        remainingRecoveryCodes: remainingRecoveryHashes.length,
      };
    });

    this.setSessionCookie(reply, result.rawToken, req);
    return {
      ok: true,
      success: true,
      usedRecovery: result.usedRecovery,
      remainingRecoveryCodes: result.remainingRecoveryCodes,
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

  /** Initiates an email password reset without leaking account existence. */
  @Post("forgot-password")
  @PublicRoute()
  async forgotPassword(@Body() rawBody: unknown, @Req() req: FastifyRequest) {
    const ip = this.getClientIp(req);
    const ipLimit = await this.redis.checkRateLimit("auth:forgot:ip", ip, 5, 3600);
    if (!ipLimit.allowed) {
      throw new HttpException("Too many password reset requests. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = ForgotPasswordSchema.parse(rawBody);
    const email = input.email.toLowerCase();
    const emailLimit = await this.redis.checkRateLimit("auth:forgot:email", email, 3, 3600);
    if (!emailLimit.allowed) {
      return {
        success: true,
        message: "If an account exists for this email, password reset instructions have been sent.",
      };
    }

    const env = getEnv();
    await this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);
      if (!user || user.status !== "active") return;

      const { raw: resetToken, hash: tokenHash } = this.crypto.generateToken(32);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

      await tx
        .update(authChallenges)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(authChallenges.userId, user.id),
            eq(authChallenges.purpose, "password_reset"),
            isNull(authChallenges.consumedAt),
          ),
        );

      await tx.insert(authChallenges).values({
        userId: user.id,
        purpose: "password_reset",
        tokenHash,
        attempts: 0,
        maxAttempts: 5,
        ipAddress: ip,
        expiresAt,
      });

      const resetUrl = `${env.APP_BASE_URL.replace(/\/$/, "")}/?resetToken=${encodeURIComponent(resetToken)}`;
      await this.queues.safeEnqueue(this.queues.notifications, "password-reset-email", {
        template: "password_reset",
        to: user.email,
        name: user.name,
        resetUrl,
        subject: "CommerceOS — Password Reset Request",
        text: `Hello ${user.name}, open this link within 30 minutes to reset your CommerceOS password: ${resetUrl}`,
      });
    });

    return {
      success: true,
      message: "If an account exists for this email, password reset instructions have been sent.",
    };
  }

  /** Completes password reset using a single-use token and revokes all existing sessions. */
  @Post("reset-password")
  @PublicRoute()
  async resetPassword(@Body() rawBody: unknown, @Req() req: FastifyRequest) {
    const ip = this.getClientIp(req);
    const limit = await this.redis.checkRateLimit("auth:reset:ip", ip, 10, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many reset attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = ResetPasswordSchema.parse(rawBody);
    const tokenHash = this.crypto.sha256(input.token);
    const newHash = await this.crypto.hashPasswordAsync(input.newPassword);

    await this.dbService.withPlatformScope(async (tx) => {
      const [challenge] = await tx
        .select()
        .from(authChallenges)
        .where(
          and(
            eq(authChallenges.tokenHash, tokenHash),
            eq(authChallenges.purpose, "password_reset"),
            isNull(authChallenges.consumedAt),
          ),
        )
        .limit(1);

      if (!challenge || challenge.expiresAt.getTime() < Date.now()) {
        throw new BadRequestException("Password reset link is invalid or has expired.");
      }

      await tx
        .update(users)
        .set({ passwordHash: newHash, updatedAt: new Date() })
        .where(eq(users.id, challenge.userId));

      await tx
        .update(authChallenges)
        .set({ consumedAt: new Date() })
        .where(eq(authChallenges.id, challenge.id));

      // Revoke ALL active sessions for security after password reset
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, challenge.userId), isNull(sessions.revokedAt)));
    });

    return { success: true, message: "Password has been reset. Please sign in with your new password." };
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
    reply.clearCookie(SESSION_COOKIE_NAME, this.buildCookieOptions(req));
    return { ok: true, success: true };
  }

  @Get("sessions")
  async listSessions(@CurrentTenant() tenant: TenantContext) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("Session management requires a browser login session.");
    }
    return this.dbService.withPlatformScope(async (tx) => {
      const rows = await tx
        .select({
          id: sessions.id,
          activeWorkspaceId: sessions.activeWorkspaceId,
          activeStoreId: sessions.activeStoreId,
          ipAddress: sessions.ipAddress,
          userAgent: sessions.userAgent,
          expiresAt: sessions.expiresAt,
          createdAt: sessions.createdAt,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, tenant.userId),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(sessions.createdAt));

      return {
        success: true,
        sessions: rows.map((s) => ({
          ...s,
          isCurrent: s.id === tenant.sessionId,
        })),
      };
    });
  }

  @Delete("sessions/:id")
  async revokeSession(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("Session management requires a browser login session.");
    }
    await this.dbService.withPlatformScope(async (tx) => {
      if (id === "others") {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(sessions.userId, tenant.userId),
              ne(sessions.id, tenant.sessionId!),
              isNull(sessions.revokedAt),
            ),
          );
      } else {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.id, id), eq(sessions.userId, tenant.userId)));
      }
    });
    return { success: true, revoked: true };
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
      const [membership] = await tx
        .select({
          member: workspaceMembers,
          role: roles,
        })
        .from(workspaceMembers)
        .innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
        .where(
          and(
            eq(workspaceMembers.userId, tenant.userId),
            eq(workspaceMembers.workspaceId, nextWorkspaceId),
            eq(workspaceMembers.status, "active"),
          ),
        )
        .limit(1);

      if (!membership) {
        throw new UnauthorizedException("You do not belong to the target workspace.");
      }

      let nextStoreId: string | null = null;
      if (input.storeId) {
        const [targetStore] = await tx
          .select()
          .from(stores)
          .where(
            and(
              eq(stores.id, input.storeId),
              eq(stores.workspaceId, nextWorkspaceId),
              eq(stores.status, "active"),
            ),
          )
          .limit(1);
        if (!targetStore) {
          throw new ForbiddenException("Target store does not belong to the selected workspace.");
        }

        const memberStoreRows = await tx
          .select()
          .from(storeMembers)
          .where(eq(storeMembers.workspaceMemberId, membership.member.id));
        if (
          memberStoreRows.length > 0 &&
          membership.role.slug !== "owner" &&
          !tenant.isPlatformSuperAdmin &&
          !memberStoreRows.some((sm) => sm.storeId === targetStore.id)
        ) {
          throw new ForbiddenException("You do not have access to the selected store.");
        }
        nextStoreId = targetStore.id;
      }

      await tx
        .update(sessions)
        .set({
          activeWorkspaceId: nextWorkspaceId,
          activeStoreId: nextStoreId,
        })
        .where(eq(sessions.id, tenant.sessionId!));
    });

    return { success: true };
  }

  @Get("invitations/:token")
  @PublicRoute()
  async inspectInvitation(
    @Param("token") token: string,
    @Req() req: FastifyRequest & { cookies?: Record<string, string | undefined> },
  ) {
    const ip = this.getClientIp(req);
    const limit = await this.redis.checkRateLimit("auth:invite:inspect", ip, 20, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many invitation checks. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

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
        .select({
          id: users.id,
          twoFactorEnabled: users.twoFactorEnabled,
        })
        .from(users)
        .where(eq(users.email, row.invite.email.toLowerCase()))
        .limit(1);

      let signedInAsInvitedUser = false;
      const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
      if (rawCookie && existingUser) {
        const sessHash = this.crypto.sha256(rawCookie);
        const [activeSess] = await tx
          .select({ userId: sessions.userId })
          .from(sessions)
          .where(
            and(
              eq(sessions.tokenHash, sessHash),
              isNull(sessions.revokedAt),
              gt(sessions.expiresAt, new Date()),
            ),
          )
          .limit(1);
        signedInAsInvitedUser = activeSess?.userId === existingUser.id;
      }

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
          isExistingUser: Boolean(existingUser),
          requiresPassword: !existingUser,
          requiresExistingAuth: Boolean(existingUser && !signedInAsInvitedUser),
          requires2fa: Boolean(existingUser && !signedInAsInvitedUser && existingUser.twoFactorEnabled),
        },
      };
    });
  }

  /**
   * Accepts a workspace invitation safely:
   * - For NEW users: requires a strong password (>= 10 chars) and creates the account + session.
   * - For EXISTING users: NEVER mints a session without authenticating the user first — requires
   *   either an active authenticated session for that exact email OR verification of their current
   *   password (plus TOTP/recovery code if 2FA is enabled). Eliminates cross-tenant Account Takeover.
   */
  @Post("accept-invite")
  @PublicRoute()
  async acceptInvitation(
    @Body() rawBody: unknown,
    @Req() req: FastifyRequest & { cookies?: Record<string, string | undefined> },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ip = this.getClientIp(req);
    const limit = await this.redis.checkRateLimit("auth:invite:accept", ip, 15, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many invitation acceptance attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const input = AcceptInviteSchema.parse(rawBody);
    const tokenHash = this.crypto.sha256(input.token);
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
      let shouldIssueNewSession = true;

      if (!user) {
        const pwd = String(input.password || "");
        if (pwd.length < 10) {
          throw new BadRequestException("Please choose a password of at least 10 characters.");
        }
        const passwordHash = await this.crypto.hashPasswordAsync(pwd);
        [user] = await tx
          .insert(users)
          .values({
            email,
            name: String(input.name || invite.name || email.split("@")[0]).trim().slice(0, 100),
            passwordHash,
            status: "active",
            lastLoginAt: new Date(),
          })
          .returning();
      } else {
        if (user.status !== "active") {
          throw new UnauthorizedException("This user account is disabled.");
        }

        // Check if caller already holds an authenticated session for this exact user
        let verifiedExistingIdentity = false;
        const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
        if (rawCookie) {
          const sessHash = this.crypto.sha256(rawCookie);
          const [activeSess] = await tx
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.tokenHash, sessHash),
                eq(sessions.userId, user.id),
                isNull(sessions.revokedAt),
                gt(sessions.expiresAt, new Date()),
              ),
            )
            .limit(1);
          if (activeSess) {
            verifiedExistingIdentity = true;
            shouldIssueNewSession = false;
            await tx
              .update(sessions)
              .set({ activeWorkspaceId: invite.workspaceId, activeStoreId: null })
              .where(eq(sessions.id, activeSess.id));
          }
        }

        if (!verifiedExistingIdentity) {
          const pwd = String(input.password || "");
          if (!pwd || !(await this.crypto.verifyPasswordAsync(pwd, user.passwordHash))) {
            throw new UnauthorizedException(
              "Existing account detected. Please enter your current CommerceOS password to accept this invitation.",
            );
          }

          if (user.twoFactorEnabled && user.totpSecretEncrypted) {
            const totpCode = String(input.totpCode || "").trim();
            if (!totpCode) {
              throw new UnauthorizedException(
                "Two-factor authentication code is required to accept this invitation.",
              );
            }
            const { secret } = this.crypto.decryptJson<{ secret: string }>(user.totpSecretEncrypted);
            const matchedStep = verifyTotpCodeWithStep(
              secret,
              totpCode,
              Math.floor(Date.now() / 1000),
              user.totpLastUsedStep,
            );
            if (matchedStep !== null) {
              await tx
                .update(users)
                .set({ totpLastUsedStep: matchedStep })
                .where(eq(users.id, user.id));
            } else {
              const recovery = consumeRecoveryCode(totpCode, user.twoFactorRecoveryCodesHash);
              if (!recovery.matched) {
                throw new UnauthorizedException("Invalid 2FA authenticator or recovery code.");
              }
              await tx
                .update(users)
                .set({ twoFactorRecoveryCodesHash: recovery.remainingHashes })
                .where(eq(users.id, user.id));
            }
          }
        }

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

      // Validate that all invited storeIds actually belong to invite.workspaceId
      let validatedStoreIds: string[] = [];
      if (Array.isArray(invite.storeIds) && invite.storeIds.length > 0) {
        const validStores = await tx
          .select({ id: stores.id })
          .from(stores)
          .where(
            and(
              eq(stores.workspaceId, invite.workspaceId),
              inArray(stores.id, invite.storeIds),
            ),
          );
        validatedStoreIds = validStores.map((s) => s.id);
        await tx.delete(storeMembers).where(eq(storeMembers.workspaceMemberId, memberId));
        if (validatedStoreIds.length > 0) {
          await tx.insert(storeMembers).values(
            validatedStoreIds.map((storeId) => ({
              workspaceId: invite.workspaceId,
              storeId,
              workspaceMemberId: memberId!,
            })),
          );
        }
      }

      await tx
        .update(workspaceInvitations)
        .set({ status: "accepted", acceptedAt: new Date() })
        .where(eq(workspaceInvitations.id, invite.id));

      let rawToken: string | null = null;
      if (shouldIssueNewSession) {
        const firstStoreId = validatedStoreIds.length === 1 ? validatedStoreIds[0] : null;
        const tokenPair = this.crypto.generateToken(32);
        rawToken = tokenPair.raw;
        await tx.insert(sessions).values({
          userId: user.id,
          tokenHash: tokenPair.hash,
          activeWorkspaceId: invite.workspaceId,
          activeStoreId: firstStoreId,
          ipAddress: ip,
          userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
          expiresAt: new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000),
        });
      }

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

      return { rawToken, user };
    });

    if (result.rawToken) {
      this.setSessionCookie(reply, result.rawToken, req);
    }
    return { success: true, user: { id: result.user.id, email: result.user.email, name: result.user.name } };
  }
}
