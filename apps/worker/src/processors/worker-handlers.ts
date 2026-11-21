import { createDecipheriv, createHash, createHmac, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Job, UnrecoverableError } from "bullmq";
import Redis from "ioredis";
import nodemailer, { type SendMailOptions } from "nodemailer";
import postgres from "postgres";
import pino from "pino";
import {
  isCancelledOrderStatus,
  normalizeCourierStatusText,
  RealtimeTenantEvent,
} from "@commerce-os/shared";

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT 100.64.0.0/10
  /^0\./,
  /^\[?::\]?$/,
  /^\[?::1\]?$/,
  /^\[?::ffff:/i,
  /^\[?fc/i,
  /^\[?fd/i,
  /^\[?fe[89ab]/i,
];

function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean.startsWith("::ffff:")) {
    const tail = clean.slice(7);
    if (tail.includes(".")) return isPrivateIpAddress(tail);
    const parts = tail.split(":");
    if (parts.length === 2) {
      const hi = parseInt(parts[0], 16);
      const lo = parseInt(parts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpAddress(ipv4);
      }
    }
    return true;
  }
  return PRIVATE_IP_PATTERNS.some((rx) => rx.test(clean));
}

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

export function decryptCreds(ciphertext?: string | null): Record<string, string> {
  if (!ciphertext || !ciphertext.startsWith("v1:")) return {};
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported credential ciphertext format.");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const authTag = Buffer.from(tagB64, "base64url");
  if (authTag.length !== 16) {
    throw new Error("Invalid credential authentication tag length.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    getMasterKey(),
    Buffer.from(ivB64, "base64url"),
    { authTagLength: 16 },
  );
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString("utf8")) as Record<string, string>;
}

/** Synchronous syntactic SSRF guard matching CryptoService.assertSafeExternalUrl. */
export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid webhook URL format.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs are allowed.");
  }
  if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
    throw new Error("Production outbound URLs must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in outbound URLs are forbidden (SSRF protection).");
  }
  const host = parsed.hostname.toLowerCase();
  const unbracketed = host.replace(/^\[|\]$/g, "");
  if (!unbracketed || (!isIP(unbracketed) && !unbracketed.includes("."))) {
    throw new Error("Single-label internal hostnames are forbidden (SSRF protection).");
  }
  if (isPrivateIpAddress(host)) {
    throw new Error("SSRF blocked private or loopback host.");
  }
  return parsed;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const res = await lookup(hostname, { all: true, verbatim: true });
  return Array.isArray(res) ? res : [res];
};

/** DNS-resolving SSRF guard — verifies all resolved IPv4/IPv6 addresses are public. */
export async function assertSafeExternalUrlAsync(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
): Promise<URL> {
  const parsed = assertSafeExternalUrl(rawUrl);
  const unbracketed = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(unbracketed)) {
    if (isPrivateIpAddress(unbracketed)) {
      throw new Error("SSRF blocked private or loopback IP.");
    }
    return parsed;
  }
  const records = await dnsLookup(unbracketed).catch(() => []);
  if (!records.length) {
    throw new Error("Webhook hostname could not be resolved.");
  }
  for (const rec of records) {
    if (isPrivateIpAddress(rec.address)) {
      throw new Error("Webhook hostname resolves to a private or loopback IP (SSRF protection).");
    }
  }
  return parsed;
}

export interface MailTransporterLike {
  sendMail(options: SendMailOptions): Promise<unknown>;
  close?(): void;
}

export interface WorkerDeps {
  sql: postgres.Sql;
  redis: Redis;
  logger: pino.Logger;
  outboundWebhooksQueue?: {
    add(name: string, data: Record<string, unknown>, opts?: { jobId?: string }): Promise<unknown>;
  } | null;
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  mailTransporter?: MailTransporterLike | null;
}

let cachedMailTransporter: MailTransporterLike | null = null;
let cachedMailKey = "";

function getPooledMailTransporter(): MailTransporterLike {
  const host = String(process.env.SMTP_HOST || "").trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === "true";
  const user = String(process.env.SMTP_USER || "").trim();
  const pass = String(process.env.SMTP_PASS || "");
  const cacheKey = `${host}:${port}:${secure}:${user}`;

  if (cachedMailTransporter && cachedMailKey === cacheKey) {
    return cachedMailTransporter;
  }
  if (cachedMailTransporter) {
    try {
      cachedMailTransporter.close?.();
    } catch {
      // ignore close errors on transporter rotation
    }
  }
  cachedMailTransporter = nodemailer.createTransport({
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    host,
    port,
    secure,
    auth: { user, pass },
  });
  cachedMailKey = cacheKey;
  return cachedMailTransporter;
}

/** Closes the pooled SMTP transporter cleanly on graceful worker shutdown. */
export function closeMailTransporter(): void {
  if (cachedMailTransporter) {
    try {
      cachedMailTransporter.close?.();
    } catch {
      // ignore close errors
    }
    cachedMailTransporter = null;
    cachedMailKey = "";
  }
}

async function publishEvent(redis: Redis, event: RealtimeTenantEvent) {
  await redis.publish(`tenant:${event.workspaceId}:events`, JSON.stringify(event)).catch(() => {});
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export async function processCourierSync(job: Job, deps: WorkerDeps) {
  const { workspaceId, orderId } = (job.data || {}) as {
    workspaceId?: string | null;
    orderId?: string | null;
  };
  const { sql, redis, logger } = deps;
  const doFetch = deps.fetchFn || fetch;

  const activeOrders = await withPlatformTx(sql, async (tx) =>
    orderId
      ? tx`
          SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.order_status,
                 o.fulfillment_status, o.version, o.courier_tracking_number, o.courier_account_id,
                 o.courier_raw_status, o.courier_normalized_status, o.delivered_at, o.returned_at,
                 o.cogs_snapshot_minor, o.cogs_snapshot_at, o.shipping_snapshot,
                 c.provider, c.api_base_url, c.credentials_encrypted
          FROM orders o
          JOIN courier_accounts c ON c.id = o.courier_account_id
          WHERE o.id = ${orderId} AND o.courier_tracking_number IS NOT NULL
        `
      : workspaceId
        ? tx`
            SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.order_status,
                   o.fulfillment_status, o.version, o.courier_tracking_number, o.courier_account_id,
                   o.courier_raw_status, o.courier_normalized_status, o.delivered_at, o.returned_at,
                   o.cogs_snapshot_minor, o.cogs_snapshot_at, o.shipping_snapshot,
                   c.provider, c.api_base_url, c.credentials_encrypted
            FROM orders o
            JOIN courier_accounts c ON c.id = o.courier_account_id
            WHERE o.workspace_id = ${workspaceId}
              AND o.courier_tracking_number IS NOT NULL
              AND o.courier_normalized_status NOT IN ('delivered', 'returned', 'cancelled')
            ORDER BY o.created_at DESC
            LIMIT 100
          `
        : tx`
            SELECT o.id, o.workspace_id, o.store_id, o.order_number, o.order_status,
                   o.fulfillment_status, o.version, o.courier_tracking_number, o.courier_account_id,
                   o.courier_raw_status, o.courier_normalized_status, o.delivered_at, o.returned_at,
                   o.cogs_snapshot_minor, o.cogs_snapshot_at, o.shipping_snapshot,
                   c.provider, c.api_base_url, c.credentials_encrypted
            FROM orders o
            JOIN courier_accounts c ON c.id = o.courier_account_id
            WHERE o.courier_tracking_number IS NOT NULL
              AND o.courier_normalized_status NOT IN ('delivered', 'returned', 'cancelled')
            ORDER BY o.courier_last_synced_at ASC NULLS FIRST
            LIMIT 100
          `,
  );

  let updatedCount = 0;
  let eventsInserted = 0;
  let failedCount = 0;

  for (const row of activeOrders) {
    try {
      if (row.provider !== "postex") continue;
      const creds = decryptCreds(row.credentials_encrypted as string | null);
      if (!creds.apiToken) continue;

      const customBase = String(row.api_base_url || "").trim();
      const baseUrl = customBase
        ? (await assertSafeExternalUrlAsync(customBase, deps.dnsLookup)).toString().replace(/\/$/, "")
        : "https://api.postex.pk";

      const res = await doFetch(
        `${baseUrl}/services/integration/api/order/v1/track-order/${encodeURIComponent(String(row.courier_tracking_number))}`,
        {
          headers: { token: creds.apiToken },
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!res.ok) {
        throw new Error(`PostEx tracking HTTP ${res.status}`);
      }
      const data = (await res.json().catch(() => null)) as { dist?: { transactionStatus?: string } } | null;
      const rawStatus = String(data?.dist?.transactionStatus || "").trim();
      if (!rawStatus) continue;

      const normalized = normalizeCourierStatusText(rawStatus, true);
      const prevRaw = row.courier_raw_status ? String(row.courier_raw_status) : null;
      const prevNorm = row.courier_normalized_status ? String(row.courier_normalized_status) : null;
      const statusChanged = rawStatus !== prevRaw || normalized !== prevNorm;
      const cancelled = isCancelledOrderStatus(String(row.order_status || ""));

      const outcome = await withPlatformTx(sql, async (tx) => {
        const now = new Date();
        let nextOrderStatus = String(row.order_status || "pending");
        let nextFulfillmentStatus = String(row.fulfillment_status || "unfulfilled");
        let nextDeliveredAt = row.delivered_at ? new Date(String(row.delivered_at)) : null;
        let nextReturnedAt = row.returned_at ? new Date(String(row.returned_at)) : null;
        let nextCogsMinor =
          row.cogs_snapshot_minor !== null && row.cogs_snapshot_minor !== undefined
            ? Number(row.cogs_snapshot_minor)
            : null;
        let nextCogsAt = row.cogs_snapshot_at ? new Date(String(row.cogs_snapshot_at)) : null;
        let stockDeducted = false;

        if (normalized === "delivered" && !cancelled) {
          nextOrderStatus = "delivered";
          nextFulfillmentStatus = "fulfilled";
          if (!nextDeliveredAt) nextDeliveredAt = now;

          const lines = await tx`
            SELECT id, product_id, variant_id, quantity, qty_reserved, qty_fulfilled, unit_cost_minor
            FROM order_items
            WHERE order_id = ${row.id}
            ORDER BY variant_id ASC NULLS LAST
          `;

          const unfulfilled = lines.filter(
            (li) => Math.max(0, Number(li.quantity || 0) - Number(li.qty_fulfilled || 0)) > 0,
          );
          if (unfulfilled.length > 0) {
            let [loc] = await tx`
              SELECT id
              FROM inventory_locations
              WHERE store_id = ${row.store_id} AND is_default = true
              LIMIT 1
            `;
            if (!loc) {
              await tx`
                INSERT INTO inventory_locations (workspace_id, store_id, name, code, is_default)
                VALUES (${row.workspace_id}, ${row.store_id}, 'Default Warehouse', 'MAIN', true)
                ON CONFLICT DO NOTHING
              `;
              [loc] = await tx`
                SELECT id
                FROM inventory_locations
                WHERE store_id = ${row.store_id}
                ORDER BY is_default DESC, created_at ASC
                LIMIT 1
              `;
            }

            if (loc) {
              for (const li of unfulfilled) {
                const remaining = Math.max(0, Number(li.quantity || 0) - Number(li.qty_fulfilled || 0));
                if (remaining <= 0) continue;
                let releasedFromItem = Math.min(Number(li.qty_reserved || 0), remaining);

                if (li.variant_id) {
                  const locked = await tx`
                    SELECT id, on_hand, reserved
                    FROM inventory_levels
                    WHERE variant_id = ${li.variant_id} AND location_id = ${loc.id}
                    FOR UPDATE
                  `;
                  const lv = locked[0];
                  if (lv) {
                    const beforeOnHand = Number(lv.on_hand || 0);
                    const afterOnHand = Math.max(0, beforeOnHand - remaining);
                    const releaseReserved = Math.min(
                      Number(lv.reserved || 0),
                      Number(li.qty_reserved || 0),
                      remaining,
                    );
                    const afterReserved = Math.max(0, Number(lv.reserved || 0) - releaseReserved);
                    releasedFromItem = releaseReserved;

                    await tx`
                      UPDATE inventory_levels
                      SET on_hand = ${afterOnHand},
                          reserved = ${afterReserved},
                          updated_at = ${now}
                      WHERE id = ${lv.id}
                    `;

                    await tx`
                      INSERT INTO inventory_movements (
                        workspace_id, store_id, product_id, variant_id, location_id,
                        quantity_change, stock_before, stock_after, reason, reference_type, reference_id, actor_id
                      )
                      VALUES (
                        ${row.workspace_id}, ${row.store_id}, ${li.product_id || null}, ${li.variant_id}, ${loc.id},
                        ${-remaining}, ${beforeOnHand}, ${afterOnHand},
                        ${`Fulfilled Order ${row.order_number}`}, 'order_fulfillment', ${row.id}, NULL
                      )
                    `;
                    stockDeducted = true;
                  }
                }

                await tx`
                  UPDATE order_items
                  SET qty_fulfilled = ${Number(li.qty_fulfilled || 0) + remaining},
                      qty_reserved = ${Math.max(0, Number(li.qty_reserved || 0) - releasedFromItem)}
                  WHERE id = ${li.id}
                `;
              }
            }
          }

          if (nextCogsMinor === null) {
            nextCogsMinor = lines.reduce(
              (sum, li) => sum + Number(li.unit_cost_minor || 0) * Number(li.quantity || 0),
              0,
            );
            nextCogsAt = now;
          }
        } else if (normalized === "returned" && !cancelled && !nextReturnedAt) {
          nextOrderStatus = "returned";
          nextReturnedAt = now;
        }

        await tx`
          UPDATE orders
          SET courier_raw_status = ${rawStatus},
              courier_normalized_status = ${normalized},
              courier_last_synced_at = ${now},
              courier_sync_error = NULL,
              order_status = ${nextOrderStatus},
              fulfillment_status = ${nextFulfillmentStatus},
              delivered_at = ${nextDeliveredAt},
              returned_at = ${nextReturnedAt},
              cogs_snapshot_minor = ${nextCogsMinor},
              cogs_snapshot_at = ${nextCogsAt},
              version = version + 1,
              updated_at = ${now}
          WHERE id = ${row.id}
        `;

        const updatedFulfillments = await tx`
          UPDATE order_fulfillments
          SET raw_status = ${rawStatus},
              normalized_status = ${normalized},
              raw_response = ${JSON.stringify(data || {})}::jsonb,
              updated_at = ${now}
          WHERE order_id = ${row.id}
            AND tracking_number = ${String(row.courier_tracking_number)}
          RETURNING id
        `;

        if (statusChanged) {
          const shippingSnap = (row.shipping_snapshot || {}) as { city?: string };
          await tx`
            INSERT INTO shipment_events (
              workspace_id, fulfillment_id, order_id, status, raw_status, location, description, occurred_at
            )
            VALUES (
              ${row.workspace_id},
              ${updatedFulfillments[0]?.id || null},
              ${row.id},
              ${normalized},
              ${rawStatus},
              ${String(shippingSnap?.city || "")},
              ${`Courier tracking synced: ${rawStatus}`},
              ${now}
            )
          `;
        }

        return { stockDeducted };
      });

      updatedCount += 1;
      if (statusChanged) eventsInserted += 1;

      await publishEvent(redis, {
        id: randomUUID(),
        workspaceId: String(row.workspace_id),
        storeId: String(row.store_id),
        type: "courier.synced",
        payload: {
          orderId: row.id,
          orderNumber: row.order_number,
          status: rawStatus,
          normalized,
          statusChanged,
        },
        occurredAt: new Date().toISOString(),
      });

      if (outcome.stockDeducted) {
        await publishEvent(redis, {
          id: randomUUID(),
          workspaceId: String(row.workspace_id),
          storeId: String(row.store_id),
          type: "inventory.updated",
          payload: { orderId: row.id, reason: "courier_delivered" },
          occurredAt: new Date().toISOString(),
        });
      }

      if (normalized === "delivered" && !cancelled && statusChanged && deps.outboundWebhooksQueue) {
        await deps.outboundWebhooksQueue
          .add(
            "order.delivered",
            {
              workspaceId: String(row.workspace_id),
              hookName: "onOrderDelivered",
              eventId: `ord-delivered-${row.id}`,
              payload: {
                orderId: row.id,
                orderNumber: row.order_number,
                trackingNumber: row.courier_tracking_number,
                status: rawStatus,
              },
            },
            { jobId: `ord-delivered-${row.id}` },
          )
          .catch(() => {});
      }
    } catch (err: unknown) {
      failedCount += 1;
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

  return { checked: activeOrders.length, updatedCount, eventsInserted, failedCount };
}

export async function processOutboundWebhook(job: Job, deps: WorkerDeps) {
  const { workspaceId, hookName, pluginKey, eventId, payload, completedPluginKeys } = (job.data || {}) as {
    workspaceId: string;
    hookName: string;
    pluginKey?: string;
    eventId?: string;
    payload: Record<string, unknown>;
    completedPluginKeys?: string[];
  };
  const { sql } = deps;
  const doFetch = deps.fetchFn || fetch;
  const resolvedEventId = String(eventId || job.id || randomUUID());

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

  const isTestEvent = job.name === "test.event" || hookName === "testEvent";
  const matchingPlugins = plugins.filter((plugin) => {
    const hooks = Array.isArray(plugin.hooks) ? (plugin.hooks as string[]) : [];
    return isTestEvent || hooks.includes(hookName);
  });

  // Fan out 1 BullMQ child job per plugin when multiple targets match without an explicit pluginKey,
  // preventing duplicate delivery to plugin #1 if plugin #2 fails and retries.
  if (!pluginKey && matchingPlugins.length > 1 && deps.outboundWebhooksQueue) {
    for (const plugin of matchingPlugins) {
      const targetKey = String(plugin.plugin_key);
      await deps.outboundWebhooksQueue.add(
        job.name || hookName,
        {
          workspaceId,
          hookName,
          pluginKey: targetKey,
          eventId: resolvedEventId,
          payload,
        },
        { jobId: `wh-${resolvedEventId}-${targetKey}` },
      );
    }
    return { fannedOut: matchingPlugins.length, eventId: resolvedEventId };
  }

  const completed = new Set<string>(Array.isArray(completedPluginKeys) ? completedPluginKeys.map(String) : []);

  for (const plugin of matchingPlugins) {
    const currentKey = String(plugin.plugin_key);
    if (completed.has(currentKey)) continue;

    const rawUrl = String(plugin.webhook_url || "").trim();
    let targetUrl: string;
    try {
      targetUrl = (await assertSafeExternalUrlAsync(rawUrl, deps.dnsLookup)).toString();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "SSRF validation failed";
      await withPlatformTx(sql, async (tx) => {
        await tx`
          INSERT INTO webhook_deliveries (workspace_id, plugin_key, hook_name, target_url, status, http_status, attempt_count, message)
          VALUES (${workspaceId}, ${currentKey}, ${hookName}, ${rawUrl.slice(0, 500)}, 'failed', NULL, ${(job.attemptsMade || 0) + 1}, ${msg.slice(0, 300)})
        `;
      });
      throw new UnrecoverableError(msg);
    }

    const secret = decryptCreds(plugin.secret_encrypted as string | null).secretHeader || "";
    const deliveryId = `${resolvedEventId}:${currentKey}`;
    const bodyText = JSON.stringify({
      id: resolvedEventId,
      event: hookName,
      source: "CommerceOS",
      workspaceId,
      timestamp: new Date().toISOString(),
      data: payload,
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-CommerceOS-Event": hookName,
      "X-CommerceOS-Delivery-Id": deliveryId,
    };
    if (secret) {
      headers["X-CommerceOS-Secret"] = secret;
      headers["X-CommerceOS-Signature"] = `sha256=${createHmac("sha256", secret).update(bodyText).digest("hex")}`;
    }

    let response: Response;
    try {
      response = await doFetch(targetUrl, {
        method: "POST",
        headers,
        body: bodyText,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network delivery failed";
      await withPlatformTx(sql, async (tx) => {
        await tx`
          INSERT INTO webhook_deliveries (workspace_id, plugin_key, hook_name, target_url, status, http_status, attempt_count, message)
          VALUES (${workspaceId}, ${currentKey}, ${hookName}, ${targetUrl}, 'failed', NULL, ${(job.attemptsMade || 0) + 1}, ${msg.slice(0, 300)})
        `;
      });
      throw new Error(msg);
    }

    const isRedirect = response.status >= 300 && response.status < 400;
    const message = isRedirect
      ? "Redirect blocked (SSRF protection)"
      : response.ok
        ? "Delivered"
        : `HTTP ${response.status}`;

    await withPlatformTx(sql, async (tx) => {
      await tx`
        INSERT INTO webhook_deliveries (workspace_id, plugin_key, hook_name, target_url, status, http_status, attempt_count, message)
        VALUES (
          ${workspaceId},
          ${currentKey},
          ${hookName},
          ${targetUrl},
          ${response.ok ? "success" : "failed"},
          ${response.status},
          ${(job.attemptsMade || 0) + 1},
          ${message}
        )
      `;
    });

    if (isRedirect) {
      throw new UnrecoverableError("Webhook redirect blocked for SSRF safety");
    }

    if (!response.ok) {
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        throw new UnrecoverableError(`Webhook target rejected request with HTTP ${response.status}`);
      }
      throw new Error(`Webhook target returned HTTP ${response.status}`);
    }

    completed.add(currentKey);
    await job
      .updateData?.({
        ...(job.data || {}),
        eventId: resolvedEventId,
        completedPluginKeys: [...completed],
      })
      .catch(() => {});
  }

  return { delivered: completed.size, eventId: resolvedEventId };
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

  logger.info(
    { workspaceId, storeId, platform, topic: event?.topic || "manual" },
    "External commerce-platform sync skipped by platform scope policy",
  );

  await publishEvent(redis, {
    id: randomUUID(),
    workspaceId,
    storeId,
    type: "integration.synced",
    payload: { integrationId, platform, topic: event?.topic || "full_sync" },
    occurredAt: new Date().toISOString(),
  });
}

function buildNotificationEmail(
  jobName: string,
  data: Record<string, unknown>,
): { template: string; subject: string; text: string; html: string } {
  const explicitTemplate = String(data.template || "").trim();
  const workspaceName = String(data.workspaceName || "CommerceOS");

  if (explicitTemplate === "password_reset" || jobName === "password-reset-email") {
    const name = String(data.name || "there");
    const resetUrl = String(data.resetUrl || "");
    const subject = String(data.subject || "CommerceOS — Password Reset Request");
    const text = String(
      data.text ||
        `Hello ${name}, open this link within 30 minutes to reset your CommerceOS password: ${resetUrl}`,
    );
    const html = `<p>Hello ${escapeHtml(name)},</p><p>Click the link below within 30 minutes to reset your CommerceOS password:</p><p><a href="${escapeHtml(resetUrl)}">${escapeHtml(resetUrl)}</a></p>`;
    return { template: "password_reset", subject, text, html };
  }

  if (explicitTemplate === "team_invitation" || jobName === "team-invitation-email") {
    const roleName = String(data.roleName || "Team Member");
    const inviteUrl = String(data.inviteUrl || "");
    const subject = String(data.subject || `You are invited to join ${workspaceName} on CommerceOS`);
    const text = String(
      data.text ||
        `You have been invited to join ${workspaceName} as ${roleName}. Open this link to accept your invitation (expires in 7 days): ${inviteUrl}`,
    );
    const html = `<p>You have been invited to join <strong>${escapeHtml(workspaceName)}</strong> as <strong>${escapeHtml(roleName)}</strong>.</p><p><a href="${escapeHtml(inviteUrl)}">Accept Invitation</a> (expires in 7 days)</p>`;
    return { template: "team_invitation", subject, text, html };
  }

  if (explicitTemplate === "order_confirmation" || jobName === "order.confirmation") {
    const orderNumber = String(data.orderNumber || "");
    const customerName = String(data.customerName || "Customer");
    const totalFormatted = String(data.totalFormatted || "");
    const subject = String(data.subject || `${workspaceName} — Order ${orderNumber} Confirmed`);
    const text = String(
      data.text ||
        `Hello ${customerName}, your order ${orderNumber} (${totalFormatted}) has been confirmed by ${workspaceName}.`,
    );
    const html = `<p>Hello ${escapeHtml(customerName)},</p><p>Your order <strong>${escapeHtml(orderNumber)}</strong> (${escapeHtml(totalFormatted)}) has been confirmed by ${escapeHtml(workspaceName)}.</p>`;
    return { template: "order_confirmation", subject, text, html };
  }

  const subject = String(data.subject || "").trim();
  const text = String(data.text || "").trim();
  const html = String(data.html || "").trim() || `<p>${escapeHtml(text)}</p>`;
  if (!subject || (!text && !data.html)) {
    throw new UnrecoverableError("Unsupported notification email payload.");
  }
  return { template: explicitTemplate || "generic", subject, text: text || subject, html };
}

export async function processNotificationEmail(job: Job, deps: WorkerDeps) {
  const data = (job.data || {}) as Record<string, unknown>;
  const to = String(data.to || "").trim();
  if (!to || !to.includes("@")) {
    throw new UnrecoverableError("Invalid or missing notification email recipient");
  }

  const email = buildNotificationEmail(job.name || "", data);
  const transporter =
    deps.mailTransporter !== undefined
      ? deps.mailTransporter
      : process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS
        ? getPooledMailTransporter()
        : null;

  if (!transporter) {
    deps.logger.info(
      { jobId: job.id, jobName: job.name, template: email.template, to },
      "SMTP not configured; skipping email dispatch",
    );
    return { skipped: true, template: email.template };
  }

  const workspaceName = String(data.workspaceName || "CommerceOS");
  await transporter.sendMail({
    from: process.env.SMTP_FROM || `"${workspaceName}" <${process.env.SMTP_USER || "noreply@commerceos.local"}>`,
    to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });

  deps.logger.info(
    { jobId: job.id, jobName: job.name, template: email.template, to },
    "Notification email dispatched",
  );
  return { sent: true, template: email.template };
}

export async function processMaintenance(_job: Job, deps: WorkerDeps) {
  const { sql, logger } = deps;
  const pixelRetentionDays = Math.max(7, Math.min(3650, Math.floor(Number(process.env.PIXEL_RETENTION_DAYS || 90))));
  const webhookRetentionDays = Math.max(7, Math.min(365, Math.floor(Number(process.env.WEBHOOK_RETENTION_DAYS || 30))));
  const notificationRetentionDays = Math.max(
    14,
    Math.min(365, Math.floor(Number(process.env.NOTIFICATION_RETENTION_DAYS || 90))),
  );

  const counts = await withPlatformTx(sql, async (tx) => {
    const pixelRes = await tx`
      DELETE FROM pixel_events WHERE created_at < NOW() - make_interval(days => ${pixelRetentionDays}::int)
    `;
    const sessionsRes = await tx`
      DELETE FROM sessions
      WHERE expires_at < NOW() OR (revoked_at IS NOT NULL AND revoked_at < NOW() - make_interval(days => 7))
    `;
    const challengesRes = await tx`
      DELETE FROM auth_challenges
      WHERE expires_at < NOW() OR (consumed_at IS NOT NULL AND consumed_at < NOW() - make_interval(days => 1))
    `;
    const expiredInvitesRes = await tx`
      UPDATE workspace_invitations
      SET status = 'expired'
      WHERE status = 'pending' AND expires_at < NOW()
    `;
    const prunedInvitesRes = await tx`
      DELETE FROM workspace_invitations
      WHERE status IN ('expired', 'revoked') AND created_at < NOW() - make_interval(days => 90)
    `;
    const webhooksRes = await tx`
      DELETE FROM webhook_deliveries
      WHERE created_at < NOW() - make_interval(days => ${webhookRetentionDays}::int)
    `;
    const notificationsRes = await tx`
      DELETE FROM notifications
      WHERE is_read = true AND created_at < NOW() - make_interval(days => ${notificationRetentionDays}::int)
    `;

    return {
      pixelEventsDeleted: Number(pixelRes.count || 0),
      sessionsDeleted: Number(sessionsRes.count || 0),
      authChallengesDeleted: Number(challengesRes.count || 0),
      invitationsExpired: Number(expiredInvitesRes.count || 0),
      invitationsDeleted: Number(prunedInvitesRes.count || 0),
      webhookDeliveriesDeleted: Number(webhooksRes.count || 0),
      notificationsDeleted: Number(notificationsRes.count || 0),
    };
  });

  logger.info(
    { pixelRetentionDays, webhookRetentionDays, notificationRetentionDays, ...counts },
    "Maintenance sweep completed",
  );

  return counts;
}
