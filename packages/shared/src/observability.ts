function generateEventId(): string {
  const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto;
  if (typeof webCrypto?.randomUUID === "function") {
    return webCrypto.randomUUID().replace(/-/g, "");
  }
  const bytes = new Uint8Array(16);
  if (typeof webCrypto?.getRandomValues === "function") {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ParsedSentryDsn {
  endpointUrl: string;
  authHeader: string;
  projectId: string;
}

export interface ErrorReporterConfig {
  service: string;
  environment: string;
  release?: string;
  sentryDsn?: string;
  alertWebhookUrl?: string;
  timeoutMs?: number;
}

export interface ErrorReporter {
  isEnabled(): boolean;
  captureException(
    err: unknown,
    context?: Record<string, unknown>,
  ): Promise<{ sentrySent: boolean; webhookSent: boolean }>;
}

const PLACEHOLDER_MARKERS = [
  "dev-only",
  "0123456789abcdef",
  "replace_with_",
  "change_me",
  "changeme",
  "example",
];

const SENSITIVE_KEY_RX =
  /password|secret|token|authorization|cookie|totp|smtppass|reseturl|inviteurl|apikey|privatekey/i;

/**
 * Checks whether a secret string is missing, too short, low-entropy, or matches
 * known development/template placeholder markers.
 */
export function isPlaceholderSecret(value: string): boolean {
  const trimmed = String(value || "").trim();
  if (trimmed.length < 16) return true;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_MARKERS.some((marker) => lower.includes(marker))) {
    return true;
  }
  return new Set(trimmed).size < 6;
}

/**
 * Parses a Sentry DSN into its Envelope ingestion URL and `X-Sentry-Auth` header.
 */
export function parseSentryDsn(dsn: string): ParsedSentryDsn | null {
  const raw = String(dsn || "").trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const publicKey = decodeURIComponent(parsed.username || "").trim();
  if (!publicKey || !parsed.host) {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const projectId = segments[segments.length - 1];
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
    return null;
  }

  const prefixSegments = segments.slice(0, -1);
  const pathPrefix = prefixSegments.length > 0 ? `/${prefixSegments.join("/")}` : "";
  const endpointUrl = `${parsed.protocol}//${parsed.host}${pathPrefix}/api/${projectId}/envelope/`;
  const authHeader = `Sentry sentry_version=7, sentry_client=commerceos/1.0, sentry_key=${publicKey}`;

  return { endpointUrl, authHeader, projectId };
}

/**
 * Recursively clones and redacts sensitive fields from error/logging context objects.
 */
export function redactSensitiveData(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return input;
  const t = typeof input;
  if (t === "string" || t === "number" || t === "boolean") return input;
  if (t === "bigint") return String(input);
  if (depth > 5) return "[Truncated]";

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveData(item, depth + 1));
  }

  if (input instanceof Error) {
    return {
      name: input.name,
      message: input.message,
      stack: input.stack,
    };
  }

  if (t === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RX.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactSensitiveData(value, depth + 1);
      }
    }
    return out;
  }

  return String(input);
}

function normalizeError(err: unknown): { type: string; value: string; stack?: string } {
  if (err instanceof Error) {
    return {
      type: err.name || "Error",
      value: err.message || "Unexpected error",
      stack: err.stack,
    };
  }
  if (typeof err === "string") {
    return { type: "Error", value: err };
  }
  try {
    return { type: "Error", value: JSON.stringify(err) };
  } catch {
    return { type: "Error", value: String(err) };
  }
}

/**
 * Zero-dependency exception reporter supporting Sentry Envelopes and custom alert webhooks.
 * Always fails silently on transport issues so error reporting never cascades faults.
 */
export function createErrorReporter(config: ErrorReporterConfig): ErrorReporter {
  const parsedDsn = parseSentryDsn(config.sentryDsn || "");
  let webhookUrl = "";
  const rawWebhook = String(config.alertWebhookUrl || "").trim();
  if (rawWebhook) {
    try {
      const u = new URL(rawWebhook);
      if (u.protocol === "https:" || u.protocol === "http:") {
        webhookUrl = u.toString();
      }
    } catch {
      webhookUrl = "";
    }
  }
  const timeoutMs = Math.max(250, config.timeoutMs ?? 3000);

  return {
    isEnabled(): boolean {
      return Boolean(parsedDsn || webhookUrl);
    },

    async captureException(
      err: unknown,
      context?: Record<string, unknown>,
    ): Promise<{ sentrySent: boolean; webhookSent: boolean }> {
      if (!parsedDsn && !webhookUrl) {
        return { sentrySent: false, webhookSent: false };
      }

      const eventId = generateEventId();
      const timestamp = new Date().toISOString();
      const norm = normalizeError(err);
      const sanitizedExtra = context
        ? (redactSensitiveData(context) as Record<string, unknown>)
        : {};

      let sentrySent = false;
      let webhookSent = false;

      const tasks: Promise<void>[] = [];

      if (parsedDsn) {
        const envelopeHeader = JSON.stringify({
          event_id: eventId,
          sent_at: timestamp,
          dsn: config.sentryDsn,
        });
        const itemHeader = JSON.stringify({ type: "event" });
        const payload = JSON.stringify({
          event_id: eventId,
          timestamp,
          level: "error",
          platform: "node",
          environment: config.environment || "production",
          ...(config.release ? { release: config.release } : {}),
          server_name: config.service,
          tags: {
            service: config.service,
          },
          exception: {
            values: [
              {
                type: norm.type,
                value: norm.value,
              },
            ],
          },
          extra: {
            ...sanitizedExtra,
            ...(norm.stack ? { stack: norm.stack } : {}),
          },
        });
        const body = `${envelopeHeader}\n${itemHeader}\n${payload}\n`;

        tasks.push(
          fetch(parsedDsn.endpointUrl, {
            method: "POST",
            headers: {
              "content-type": "application/x-sentry-envelope",
              "x-sentry-auth": parsedDsn.authHeader,
            },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          })
            .then((res) => {
              sentrySent = res.ok;
            })
            .catch(() => {
              sentrySent = false;
            }),
        );
      }

      if (webhookUrl) {
        const alertPayload = JSON.stringify({
          eventId,
          timestamp,
          service: config.service,
          environment: config.environment || "production",
          release: config.release || undefined,
          error: {
            type: norm.type,
            message: norm.value,
          },
          context: sanitizedExtra,
        });

        tasks.push(
          fetch(webhookUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: alertPayload,
            signal: AbortSignal.timeout(timeoutMs),
          })
            .then((res) => {
              webhookSent = res.ok;
            })
            .catch(() => {
              webhookSent = false;
            }),
        );
      }

      await Promise.allSettled(tasks);
      return { sentrySent, webhookSent };
    },
  };
}
