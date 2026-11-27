import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "pino";

export interface WorkerHealthServerOptions {
  port: number;
  host?: string;
  enabled?: boolean;
  checkReady: () => Promise<{ ok: boolean; details?: Record<string, unknown> }>;
  getStats: () => Record<string, unknown>;
  logger?: Pick<Logger, "info" | "warn" | "error">;
}

export interface WorkerHealthServerHandle {
  port: number;
  close: () => Promise<void>;
}

/**
 * Lightweight loopback-only HTTP health/readiness endpoint for the BullMQ worker.
 * Returns HTTP 200 on `/health` while the process is alive and `/ready` when Postgres + Redis are healthy.
 */
export async function startWorkerHealthServer(
  opts: WorkerHealthServerOptions,
): Promise<WorkerHealthServerHandle> {
  if (opts.enabled === false || !Number.isFinite(opts.port) || opts.port < 0) {
    return {
      port: 0,
      close: async () => {},
    };
  }

  const host = opts.host || "127.0.0.1";
  const server = http.createServer(async (req, res) => {
    const pathname = String(req.url || "/").split("?")[0];
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");

    if (pathname === "/health") {
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          status: "ok",
          service: "commerce-os-worker",
          uptimeSeconds: Math.round(process.uptime()),
          ...opts.getStats(),
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    if (pathname === "/ready") {
      try {
        const ready = await opts.checkReady();
        res.statusCode = ready.ok ? 200 : 503;
        res.end(
          JSON.stringify({
            status: ready.ok ? "ready" : "not_ready",
            service: "commerce-os-worker",
            ...(ready.details ? { checks: ready.details } : {}),
            timestamp: new Date().toISOString(),
          }),
        );
      } catch (err) {
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            status: "not_ready",
            service: "commerce-os-worker",
            error: err instanceof Error ? err.message : "Readiness check failed",
            timestamp: new Date().toISOString(),
          }),
        );
      }
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ status: "not_found" }));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(opts.port, host);
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? opts.port;
  opts.logger?.info({ host, port: boundPort }, "Worker health endpoint listening");

  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
