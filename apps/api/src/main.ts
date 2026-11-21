import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyMultipart from "@fastify/multipart";
import pino from "pino";
import { AppModule } from "./app.module";
import { getEnv } from "./config/env";

async function bootstrap() {
  const env = getEnv();
  const logger = pino({
    level: env.NODE_ENV === "production" ? "info" : "debug",
    redact: [
      "req.headers.authorization",
      "req.headers.cookie",
      "password",
      "apiToken",
      "apiSecret",
      "accessToken",
    ],
  });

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

  await app.listen(env.API_PORT, "0.0.0.0");
  logger.info({ port: env.API_PORT, env: env.NODE_ENV }, "CommerceOS API listening on Fastify");
}

bootstrap().catch((err) => {
  console.error("Failed to start CommerceOS API:", err);
  process.exit(1);
});
