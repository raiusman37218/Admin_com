import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { FastifyRequest } from "fastify";
import { getEnv } from "../../config/env";
import { SESSION_COOKIE_NAME } from "./auth-tenant.guard";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Verifies Origin / Sec-Fetch-Site headers on cookie-authenticated state-changing
 * requests to stop cross-site request forgery (CSRF). Webhook & Bearer API key
 * requests bypass CSRF because they do not rely on ambient browser cookies.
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
    if (req.url.startsWith("/api/v1/webhooks/")) return true;
    if (String(req.headers.authorization || "").startsWith("Bearer ")) return true;
    if (!req.cookies?.[SESSION_COOKIE_NAME]) return true;

    const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
    if (secFetchSite === "cross-site") {
      throw new ForbiddenException("Cross-site state mutation blocked (CSRF).");
    }

    const origin = String(req.headers.origin || "").replace(/\/$/, "");
    if (origin && !this.allowedOrigins.has(origin)) {
      throw new ForbiddenException(`Origin ${origin} is not allowed.`);
    }

    return true;
  }
}
