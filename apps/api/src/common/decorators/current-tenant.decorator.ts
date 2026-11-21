import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export interface TenantContext {
  userId: string;
  email: string;
  name: string;
  isPlatformSuperAdmin: boolean;
  sessionId?: string;
  apiKeyId?: string;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  defaultCurrency: string;
  storeId: string | null;
  storeCurrency: string;
  roleSlug: string;
  roleName: string;
  permissions: string[];
  allowedStoreIds: string[] | null; // null means unrestricted across workspace stores
  requestId: string;
  ipAddress: string;
}

export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantContext => {
    const req = ctx.switchToHttp().getRequest<{ tenantContext?: TenantContext }>();
    if (!req.tenantContext) {
      throw new Error("TenantContext not attached; ensure AuthTenantGuard is active.");
    }
    return req.tenantContext;
  },
);
