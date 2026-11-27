import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyMultipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import pino from "pino";
import { createErrorReporter } from "@commerce-os/shared";
import { AppModule } from "./app.module";
import { getEnv } from "./config/env";

const REQUEST_ID_RX = /^[a-zA-Z0-9._-]{1,64}$/;

type InstrumentedRequest = FastifyRequest & {
  _reqStartNs?: bigint;
  _reqId?: string;
  tenant?: { workspaceId?: string };
};

async function bootstrap() {
  const env = getEnv();
  const logger = pino({
    base: {
      service: "commerce-os-api",
      env: env.NODE_ENV,
      ...(env.APP_RELEASE ? { release: env.APP_RELEASE } : {}),
    },
    level: env.LOG_LEVEL || (env.NODE_ENV === "production" ? "info" : "debug"),
    redact: [
      "req.headers.authorization",
      "req.headers.cookie",
      "password",
      "apiToken",
      "apiSecret",
      "accessToken",
      "smtpPass",
      "totp",
    ],
  });

  const errorReporter = createErrorReporter({
    service: "commerce-os-api",
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV,
    release: env.APP_RELEASE || undefined,
    sentryDsn: env.SENTRY_DSN || undefined,
    alertWebhookUrl: env.ERROR_ALERT_WEBHOOK_URL || undefined,
  });

  if (env.NODE_ENV === "production" && !env.APP_BASE_URL.startsWith("https://")) {
    logger.warn(
      { appBaseUrl: env.APP_BASE_URL },
      "APP_BASE_URL is not HTTPS in production mode — terminate TLS at your reverse proxy or load balancer",
    );
  }

  const adapter = new FastifyAdapter({
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 10 * 1024 * 1024,
    keepAliveTimeout: 75000,
  });

  // NestJS built-in rawBody support preserves exact raw bytes on req.rawBody for HMAC webhooks
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    rawBody: true,
  });

  const httpServer = app.getHttpServer();
  if (httpServer) {
    httpServer.keepAliveTimeout = 75000;
    httpServer.headersTimeout = 76000;
    httpServer.requestTimeout = 120000;
  }

  const fastify = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
  fastify.addHook("onRequest", (request: FastifyRequest, reply: FastifyReply, done) => {
    const req = request as InstrumentedRequest;
    const rawHeaderId = String(request.headers["x-request-id"] || "").trim();
    const reqId = REQUEST_ID_RX.test(rawHeaderId) ? rawHeaderId : randomUUID();
    req.headers["x-request-id"] = reqId;
    req._reqId = reqId;
    req._reqStartNs = process.hrtime.bigint();
    reply.header("x-request-id", reqId);
    done();
  });

  fastify.addHook("onResponse", (request: FastifyRequest, reply: FastifyReply, done) => {
    const req = request as InstrumentedRequest;
    const safePath = String(request.url || "").split("?")[0];
    const statusCode = reply.statusCode;
    const durationMs = req._reqStartNs
      ? Number((Number(process.hrtime.bigint() - req._reqStartNs) / 1e6).toFixed(2))
      : undefined;
    const workspaceId =
      req.tenant?.workspaceId ||
      (typeof request.headers["x-workspace-id"] === "string"
        ? request.headers["x-workspace-id"]
        : undefined);
    const meta = {
      requestId: req._reqId,
      method: request.method,
      path: safePath,
      statusCode,
      durationMs,
      ...(workspaceId ? { workspaceId } : {}),
    };
    if (statusCode >= 500) {
      logger.error(meta, "HTTP request completed with server error");
    } else if (statusCode >= 400) {
      logger.warn(meta, "HTTP request completed with client error");
    } else if (safePath.startsWith("/api/v1/health") && statusCode === 200) {
      logger.debug(meta, "Health probe succeeded");
    } else {
      logger.info(meta, "HTTP request completed");
    }
    done();
  });

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  });

  await app.register(fastifyCookie, {
    secret: env.AUTH_SECRET,
  });

  const origins = env.CORS_ALLOWED_ORIGINS.split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  await app.register(fastifyCors, {
    origin: origins,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Workspace-Id",
      "X-Store-Id",
      "X-Request-Id",
    ],
  });

  await app.register(fastifyMultipart, {
    limits: {
      files: 8,
      fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
    },
  });

  app.enableShutdownHooks();

  process.on("unhandledRejection", (reason) => {
    logger.error(
      { err: reason instanceof Error ? { name: reason.name, message: reason.message, stack: reason.stack } : reason },
      "Unhandled promise rejection in API process",
    );
    void errorReporter.captureException(reason, { kind: "unhandledRejection" });
  });

  let shuttingDownOnFatal = false;
  process.on("uncaughtException", (err) => {
    logger.fatal(
      { err: { name: err.name, message: err.message, stack: err.stack } },
      "Uncaught exception in API process — initiating graceful shutdown",
    );
    if (shuttingDownOnFatal) return;
    shuttingDownOnFatal = true;
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    forceTimer.unref?.();
    void Promise.allSettled([
      errorReporter.captureException(err, { kind: "uncaughtException" }),
      app.close(),
    ]).finally(() => {
      clearTimeout(forceTimer);
      process.exit(1);
    });
  });

  await app.listen(env.API_PORT, "0.0.0.0");
  logger.info(
    {
      port: env.API_PORT,
      env: env.NODE_ENV,
      release: env.APP_RELEASE || undefined,
      errorMonitoring: errorReporter.isEnabled(),
    },
    "CommerceOS API listening on Fastify",
  );
}

bootstrap().catch((err) => {
  console.error("Failed to start CommerceOS API:", err);
  process.exit(1);
});
