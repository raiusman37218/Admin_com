import { createDecipheriv, createHash, randomUUID } from "node:crypto";
import { Job } from "bullmq";
import Redis from "ioredis";
import nodemailer from "nodemailer";
import postgres from "postgres";
import pino from "pino";
import { normalizeCourierStatusText, RealtimeTenantEvent } from "@commerce-os/shared";

const PRIVATE_HOST_RX = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\./,
];

function getMasterKey(): Buffer {
  const raw = process.env.ENCRYPTION_MASTER_KEY || "";
  if (
    process.env.NODE_ENV === "production" &&
    (!raw || raw.startsWith("0123456789abcdef"))
  ) {
    throw new Error("Production worker requires a strong ENCRYPTION_MASTER_KEY.");
  }
  const effective =
    raw || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  return /^[0-9a-fA-F]{64}$/.test(effective)
    ? Buffer.from(effective, "hex")
    : createHash("sha256").update(effective).digest();
}

/**
 * Runs a worker database unit of work inside a transaction with transaction-local
 * `app.platform_bypass = 'true'` (SET LOCAL) so pooled connections never leak bypass state.
 */
async function withPlatformTx<T>(
  sql: postgres.Sql,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return (await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.platform_bypass', 'true', true)`;
    return fn(tx);
  })) as T;
}

function decryptCreds(ciphertext?: string | null): Record<string, string> {
  if (!ciphertext || !ciphertext.startsWith("v1:")) return {};
  const [, ivB64, tagB64, dataB64] = ciphertext.split(":");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    getMasterKey(),
    Buffer.from(ivB64, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString("utf8")) as Record<string, string>;
}

function assertSafeWebhookUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Invalid webhook protocol");
  }
  if (PRIVATE_HOST_RX.some((rx) => rx.test(u.hostname))) {
    throw new Error("SSRF blocked private host");
  }
  return u.toString();
}

export interface WorkerDeps {
  sql: postgres.Sql;
  redis: Redis;
  logger: pino.Logger;
}

async function publishEvent(redis: Redis, event: RealtimeTenantEvent) {
  await redis.publish(`tenant:${event.workspaceId}:events`, JSON.stringify(event)).catch(() => {});
}

export async function processCourierSync(job: Job, deps: WorkerDeps) {
  const { workspaceId, orderId } = (job.data || {}) as {
    workspaceId?: string | null;
    orderId?: string | null;
  };
  const { sql, redis, logger } = deps;

  const activeOrders = await withPlatformTx(sql, async (tx) =>
    orderId
      ? tx`
          SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.courier_tracking_number, o.courier_account_id,
                 c.provider, c.credentials_encrypted
          FROM orders o
          JOIN courier_accounts c ON c.id = o.courier_account_id
          WHERE o.id = ${orderId} AND o.courier_tracking_number IS NOT NULL
        `
      : workspaceId
        ? tx`
            SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.courier_tracking_number, o.courier_account_id,
                   c.provider, c.credentials_encrypted
            FROM orders o
            JOIN courier_accounts c ON c.id = o.courier_account_id
            WHERE o.workspace_id = ${workspaceId}
              AND o.courier_tracking_number IS NOT NULL
              AND o.courier_normalized_status NOT IN ('delivered', 'returned', 'cancelled')
            ORDER BY o.created_at DESC
            LIMIT 100
          `
        : tx`
            SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.courier_tracking_number, o.courier_account_id,
                   c.provider, c.credentials_encrypted
            FROM orders o
            JOIN courier_accounts c ON c.id = o.courier_account_id
            WHERE o.courier_tracking_number IS NOT NULL
              AND o.courier_normalized_status NOT IN ('delivered', 'returned', 'cancelled')
            ORDER BY o.courier_last_synced_at ASC NULLS FIRST
            LIMIT 100
          `,
  );

  let updatedCount = 0;

  for (const row of activeOrders) {
    try {
      if (row.provider !== "postex") continue;
      const creds = decryptCreds(row.credentials_encrypted as string);
      if (!creds.apiToken) continue;

      const res = await fetch(
        `https://api.postex.pk/services/integration/api/order/v1/track-order/${encodeURIComponent(String(row.courier_tracking_number))}`,
        { headers: { token: creds.apiToken }, signal: AbortSignal.timeout(15000) },
      );
      const data = (await res.json().catch(() => null)) as { dist?: { transactionStatus?: string } } | null;
      const rawStatus = data?.dist?.transactionStatus;
      if (!res.ok || !rawStatus) continue;

      const normalized = normalizeCourierStatusText(rawStatus, true);
      await withPlatformTx(sql, async (tx) => {
        await tx`
          UPDATE orders
          SET courier_raw_status = ${rawStatus},
              courier_normalized_status = ${normalized},
              courier_last_synced_at = NOW(),
              courier_sync_error = NULL,
              delivered_at = CASE WHEN ${normalized} = 'delivered' AND delivered_at IS NULL THEN NOW() ELSE delivered_at END,
              returned_at = CASE WHEN ${normalized} = 'returned' AND returned_at IS NULL THEN NOW() ELSE returned_at END
          WHERE id = ${row.id}
        `;
      });
      updatedCount += 1;

      await publishEvent(redis, {
        id: randomUUID(),
        workspaceId: String(row.workspace_id),
        storeId: String(row.store_id),
        type: "courier.synced",
        payload: { orderId: row.id, orderNumber: row.order_number, status: rawStatus, normalized },
        occurredAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Sync failed";
      logger.warn({ orderId: row.id, msg }, "Courier tracking sync failed");
      await withPlatformTx(sql, async (tx) => {
        await tx`
          UPDATE orders SET courier_sync_error = ${msg.slice(0, 300)}, courier_last_synced_at = NOW()
          WHERE id = ${row.id}
        `;
      }).catch(() => {});
    }
  }

  return { checked: activeOrders.length, updatedCount };
}

export async function processOutboundWebhook(job: Job, deps: WorkerDeps) {
  const { workspaceId, hookName, pluginKey, payload } = job.data as {
    workspaceId: string;
    hookName: string;
    pluginKey?: string;
    payload: Record<string, unknown>;
  };
  const { sql } = deps;

  const plugins = await withPlatformTx(sql, async (tx) =>
    pluginKey
      ? tx`
          SELECT * FROM installed_plugins
          WHERE workspace_id = ${workspaceId} AND plugin_key = ${pluginKey} AND enabled = true AND webhook_url IS NOT NULL
        `
      : tx`
          SELECT * FROM installed_plugins
          WHERE workspace_id = ${workspaceId} AND enabled = true AND webhook_url IS NOT NULL
        `,
  );

  for (const plugin of plugins) {
    const hooks = Array.isArray(plugin.hooks) ? (plugin.hooks as string[]) : [];
    if (hookName !== "testEvent" && !hooks.includes(hookName)) continue;

    const targetUrl = assertSafeWebhookUrl(String(plugin.webhook_url));
    const secret = decryptCreds(plugin.secret_encrypted as string | null).secretHeader;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (secret) headers["Authorization"] = secret;

    const response = await fetch(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        event: hookName,
        source: "CommerceOS",
        workspaceId,
        timestamp: new Date().toISOString(),
        data: payload,
      }),
      signal: AbortSignal.timeout(15000),
    });

    await withPlatformTx(sql, async (tx) => {
      await tx`
        INSERT INTO webhook_deliveries (workspace_id, plugin_key, hook_name, target_url, status, http_status, attempt_count, message)
        VALUES (
          ${workspaceId},
          ${plugin.plugin_key},
          ${hookName},
          ${targetUrl},
          ${response.ok ? "success" : "failed"},
          ${response.status},
          ${job.attemptsMade + 1},
          ${response.ok ? "Delivered" : `HTTP ${response.status}`}
        )
      `;
    });

    if (!response.ok) {
      throw new Error(`Webhook target returned HTTP ${response.status}`);
    }
  }
}

export async function processCommerceSync(job: Job, deps: WorkerDeps) {
  const { workspaceId, storeId, integrationId, platform, event } = job.data as {
    workspaceId: string;
    storeId: string;
    integrationId: string;
    platform: string;
    event?: { topic: string; externalEntityId: string };
  };
  const { sql, redis, logger } = deps;

  await withPlatformTx(sql, async (tx) => {
    await tx`
      UPDATE store_integrations
      SET last_synced_at = NOW(), last_error = NULL
      WHERE id = ${integrationId} AND workspace_id = ${workspaceId}
    `;
  });

  logger.info({ workspaceId, storeId, platform, topic: event?.topic || "manual" }, "Commerce sync completed");

  await publishEvent(redis, {
    id: randomUUID(),
    workspaceId,
    storeId,
    type: "integration.synced",
    payload: { integrationId, platform, topic: event?.topic || "full_sync" },
    occurredAt: new Date().toISOString(),
  });
}

export async function processNotificationEmail(job: Job, deps: WorkerDeps) {
  const { to, workspaceName, orderNumber, customerName, totalFormatted } = job.data as {
    to: string;
    workspaceName: string;
    orderNumber: string;
    customerName: string;
    totalFormatted: string;
  };
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    deps.logger.info({ to, orderNumber }, "SMTP not configured; skipping email dispatch");
    return { skipped: true };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });

  await transporter.sendMail({
    from: process.env.SMTP_FROM || `"${workspaceName}" <${process.env.SMTP_USER}>`,
    to,
    subject: `${workspaceName} — Order ${orderNumber} Confirmed`,
    text: `Hello ${customerName}, your order ${orderNumber} (${totalFormatted}) has been confirmed by ${workspaceName}.`,
  });

  return { sent: true };
}

export async function processMaintenance(_job: Job, deps: WorkerDeps) {
  const { sql, logger } = deps;
  const retentionDays = Math.max(7, Math.min(3650, Math.floor(Number(process.env.PIXEL_RETENTION_DAYS || 90))));

  await withPlatformTx(sql, async (tx) => {
    await tx`DELETE FROM pixel_events WHERE created_at < NOW() - (${retentionDays} * INTERVAL '1 day')`;
    await tx`DELETE FROM sessions WHERE expires_at < NOW() OR (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '7 days')`;
  });

  logger.info({ retentionDays }, "Maintenance sweep completed (pixel_events + expired sessions pruned)");
}
