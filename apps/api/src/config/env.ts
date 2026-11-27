import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isPlaceholderSecret } from "@commerce-os/shared";

let dotEnvLoaded = false;

function loadDotEnvFiles(): void {
  if (dotEnvLoaded) return;
  dotEnvLoaded = true;
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), ".env.local"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), "../../.env.local"),
    path.resolve(__dirname, "../../../../.env"),
    path.resolve(__dirname, "../../../../.env.local"),
  ];
  const seen = new Set<string>();
  for (const filePath of candidates) {
    if (seen.has(filePath) || !existsSync(filePath)) continue;
    seen.add(filePath);
    try {
      const content = readFileSync(filePath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && (process.env[key] === undefined || process.env[key] === "")) {
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable env file
    }
  }
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_BASE_URL: z.string().url().default("http://localhost:3000"),
  CORS_ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),

  // PostgreSQL 17
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://commerce_app:change_me@localhost:5432/commerce_os"),
  DATABASE_ADMIN_URL: z.string().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).default(20),

  // Redis / Valkey
  REDIS_URL: z.string().default("redis://localhost:6379"),

  // Auth & Envelope Encryption
  AUTH_SECRET: z.string().min(16).default("dev-only-change-me-to-64-hex-chars-in-production"),
  ENCRYPTION_MASTER_KEY: z
    .string()
    .min(32)
    .default("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  COOKIE_DOMAIN: z.string().optional().default(""),
  TRUST_PROXY: z
    .string()
    .transform((v) => v === "true" || v === "1")
    .default("true"),

  // Cloudflare R2 (S3-compatible)
  R2_ACCOUNT_ID: z.string().optional().default(""),
  R2_ACCESS_KEY_ID: z.string().optional().default(""),
  R2_SECRET_ACCESS_KEY: z.string().optional().default(""),
  R2_BUCKET_NAME: z.string().optional().default("commerce-os-media"),
  R2_ENDPOINT: z.string().optional().default(""),
  R2_PUBLIC_BASE_URL: z.string().optional().default(""),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(50).default(12),

  // Observability, Error Monitoring, Database App Role & SMTP Diagnostics
  LOG_LEVEL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional(),
  ),
  APP_RELEASE: z.string().optional().default(""),
  SENTRY_DSN: z.string().optional().default(""),
  SENTRY_ENVIRONMENT: z.string().optional().default(""),
  ERROR_ALERT_WEBHOOK_URL: z.string().optional().default(""),
  DATABASE_APP_ROLE: z.string().optional().default("commerce_app"),
  SMTP_HOST: z.string().optional().default(""),
  SMTP_PORT: z.preprocess(
    (v) => (v === "" || v === undefined ? 587 : v),
    z.coerce.number().int().min(1).max(65535),
  ),
  SMTP_FROM: z.string().optional().default(""),

  // SaaS Billing Gateways (Optional — Stripe card checkout + webhook signature verification)
  STRIPE_SECRET_KEY: z.string().optional().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(""),

  // TypeSafe AI — Jev System One Decision Model (Product Color & Category Detection)
  TYPESAFE_API_KEY: z.string().optional().default(""),
  TYPESAFE_BASE_URL: z.string().optional().default(""),
  TYPESAFE_DEFAULT_MODEL: z.string().optional().default("jev-latest"),
});

export type AppEnv = z.infer<typeof EnvSchema>;

let cachedEnv: AppEnv | null = null;

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;
  loadDotEnvFiles();
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  if (
    parsed.data.NODE_ENV === "production" &&
    (parsed.data.AUTH_SECRET.length < 32 ||
      isPlaceholderSecret(parsed.data.AUTH_SECRET) ||
      parsed.data.ENCRYPTION_MASTER_KEY.length < 32 ||
      isPlaceholderSecret(parsed.data.ENCRYPTION_MASTER_KEY))
  ) {
    throw new Error("Production requires strong non-placeholder AUTH_SECRET and ENCRYPTION_MASTER_KEY (min 32 chars).");
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}
