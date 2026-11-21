import { SetMetadata } from "@nestjs/common";
import { Permission } from "@commerce-os/shared";

export const PERMISSIONS_METADATA_KEY = "commerce_os_permissions";
export const IS_PUBLIC_ROUTE_KEY = "commerce_os_public_route";

export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_METADATA_KEY, permissions);

export const PublicRoute = () => SetMetadata(IS_PUBLIC_ROUTE_KEY, true);
