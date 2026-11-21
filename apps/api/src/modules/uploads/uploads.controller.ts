import { BadRequestException, Body, Controller, Post, Req } from "@nestjs/common";
import { FastifyRequest } from "fastify";
import { R2StorageService } from "../../common/r2-storage.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";

@Controller("api/v1/uploads")
export class UploadsController {
  constructor(private readonly r2: R2StorageService) {}

  /**
   * Direct presigned PUT URL generation for browser -> Cloudflare R2 uploads ($0 egress).
   */
  @Post("presign")
  @RequirePermissions("products:write")
  async presignUpload(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { mimeType?: string; folder?: string; contentLength?: number },
  ) {
    if (!body?.mimeType) throw new BadRequestException("mimeType is required.");
    const result = await this.r2.createPresignedPutUrl({
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId || "shared",
      folder: body.folder || "products",
      mimeType: body.mimeType,
      contentLength:
        body.contentLength !== undefined ? Number(body.contentLength) : undefined,
    });
    return { success: true, ...result };
  }

  /**
   * Server-validated multipart upload (verifies magic bytes before uploading to Cloudflare R2).
   * Replaces both local-disk `public/product-uploads` and the legacy Supabase Storage fallback!
   */
  @Post("images")
  @RequirePermissions("products:write")
  async uploadMultipart(
    @CurrentTenant() tenant: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    if (typeof req.parts !== "function") {
      throw new BadRequestException("Multipart upload plugin is not active.");
    }
    const urls: string[] = [];
    let count = 0;

    for await (const part of req.parts()) {
      if (part.type !== "file") continue;
      count += 1;
      if (count > 8) throw new BadRequestException("Maximum 8 images per upload batch.");
      const buffer = await part.toBuffer();
      const uploaded = await this.r2.uploadImage({
        workspaceId: tenant.workspaceId,
        storeId: tenant.storeId || "shared",
        folder: "products",
        mimeType: part.mimetype,
        buffer,
      });
      urls.push(uploaded.url);
    }

    if (!urls.length) throw new BadRequestException("Select at least one image file.");
    return { success: true, urls, url: urls[0], provider: "cloudflare_r2" };
  }
}
