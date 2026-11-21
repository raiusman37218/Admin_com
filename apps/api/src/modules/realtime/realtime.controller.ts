import { Controller, Get, Res } from "@nestjs/common";
import { FastifyReply } from "fastify";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";

/**
 * Authenticated Server-Sent Events (SSE) realtime stream scoped strictly to the
 * authenticated user's active workspace, optional store scope, and optional userId via Redis Pub/Sub.
 */
@Controller("api/v1/stream")
export class RealtimeController {
  constructor(private readonly redis: RedisService) {}

  @Get()
  async streamTenantEvents(
    @CurrentTenant() tenant: TenantContext,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const writeSafe = (chunk: string) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      try {
        reply.raw.write(chunk);
      } catch {
        // Client disconnected mid-write
      }
    };

    const writeEvent = (event: string, data: unknown) => {
      writeSafe(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent("connected", {
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId,
      connectedAt: new Date().toISOString(),
    });

    const unsubscribe = await this.redis.subscribeTenantEvents(tenant.workspaceId, (evt) => {
      if (evt.userId && evt.userId !== tenant.userId) return;
      if (evt.storeId) {
        if (tenant.storeId && evt.storeId !== tenant.storeId) return;
        if (tenant.allowedStoreIds && !tenant.allowedStoreIds.includes(evt.storeId)) return;
      }
      writeEvent(evt.type, evt);
    });

    const heartbeat = setInterval(() => {
      writeSafe(`: heartbeat ${Date.now()}\n\n`);
    }, 25000);
    heartbeat.unref?.();

    let cleanedUp = false;
    await new Promise<void>((resolve) => {
      const cleanup = async () => {
        if (cleanedUp) return;
        cleanedUp = true;
        clearInterval(heartbeat);
        await unsubscribe();
        resolve();
      };
      if (reply.raw.destroyed || reply.raw.writableEnded) {
        void cleanup();
        return;
      }
      reply.raw.on("close", cleanup);
      reply.raw.on("error", cleanup);
    });
  }
}
