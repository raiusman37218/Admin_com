import { Controller, Get, Res } from "@nestjs/common";
import { FastifyReply } from "fastify";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";

/**
 * Authenticated Server-Sent Events (SSE) realtime stream scoped strictly to the
 * authenticated user's active workspace via Redis Pub/Sub.
 * Replaces legacy 30s and 45s client-side `setInterval` polling loops!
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

    const writeEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent("connected", {
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId,
      connectedAt: new Date().toISOString(),
    });

    const unsubscribe = await this.redis.subscribeTenantEvents(tenant.workspaceId, (evt) => {
      if (evt.storeId) {
        if (tenant.storeId && evt.storeId !== tenant.storeId) return;
        if (tenant.allowedStoreIds && !tenant.allowedStoreIds.includes(evt.storeId)) return;
      }
      writeEvent(evt.type, evt);
    });

    const heartbeat = setInterval(() => {
      reply.raw.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25000);

    await new Promise<void>((resolve) => {
      reply.raw.on("close", async () => {
        clearInterval(heartbeat);
        await unsubscribe();
        resolve();
      });
    });
  }
}
