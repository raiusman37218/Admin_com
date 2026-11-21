import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { FastifyRequest } from "fastify";
import { getEnv } from "../../config/env";
import { SESSION_COOKIE_NAME } from "./auth-tenant.guard";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function extractOriginFromReferer(referer: string): string {
  try {
    return new URL(referer).origin.replace(/\/$/, "");
  } catch {
    return "";
  }
}

/**
 * Fail-closed CSRF verification for cookie-authenticated state-changing requests.
 * Only verified `Bearer cos_...` API key requests and HMAC-signed webhook endpoints
 * bypass CSRF because they do not rely on ambient browser cookies.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly allowedOrigins: Set<string>;

  constructor() {
    const env = getEnv();
    const list = [env.APP_BASE_URL, ...env.CORS_ALLOWED_ORIGINS.split(",")]
      .map((s) => s.trim().replace(/\/$/, ""))
      .filter(Boolean);
    this.allowedOrigins = new Set(list);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<
      FastifyRequest & { cookies?: Record<string, string | undefined> }
    >();

    if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
    const pathOnly = String(req.url || "").split("?")[0];
    if (pathOnly.startsWith("/api/v1/webhooks/")) return true;

    const authHeader = String(req.headers.authorization || "").trim();
    if (authHeader.startsWith("Bearer cos_")) return true;

    if (!req.cookies?.[SESSION_COOKIE_NAME]) return true;

    const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
    if (secFetchSite === "cross-site") {
      throw new ForbiddenException("Cross-site state mutation blocked (CSRF).");
    }

    const origin = String(req.headers.origin || "").replace(/\/$/, "");
    if (origin) {
      if (!this.allowedOrigins.has(origin)) {
        throw new ForbiddenException(`Origin ${origin} is not allowed.`);
      }
      return true;
    }

    const refererOrigin = extractOriginFromReferer(String(req.headers.referer || ""));
    if (refererOrigin) {
      if (!this.allowedOrigins.has(refererOrigin)) {
        throw new ForbiddenException(`Referer origin ${refererOrigin} is not allowed.`);
      }
      return true;
    }

    // Reject if Sec-Fetch-Site is same-site (untrusted sibling subdomain) or completely absent
    if (secFetchSite === "same-origin" || secFetchSite === "none") {
      return true;
    }

    throw new ForbiddenException("Missing Origin or Sec-Fetch-Site header on state-changing request (CSRF).");
  }
}
