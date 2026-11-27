import { Module } from "@nestjs/common";
import { CoreModule } from "./common/core.module";
import { AuthController } from "./modules/auth/auth.controller";
import { WorkspacesController } from "./modules/workspaces/workspaces.controller";
import { CatalogController } from "./modules/catalog/catalog.controller";
import { ProductAiService } from "./modules/catalog/product-ai.service";
import { InventoryController } from "./modules/inventory/inventory.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { AnalyticsController } from "./modules/analytics/analytics.controller";
import { FinanceController } from "./modules/finance/finance.controller";
import { FinanceReportService } from "./modules/finance/finance-report.service";
import { CouriersController } from "./modules/couriers/couriers.controller";
import { DispatchRoutingController } from "./modules/couriers/dispatch-routing.controller";
import { PostExCourierAdapter } from "./modules/couriers/adapters/postex.adapter";
import { TcsCourierAdapter } from "./modules/couriers/adapters/tcs.adapter";
import { LeopardsCourierAdapter } from "./modules/couriers/adapters/leopards.adapter";
import { TraxCourierAdapter } from "./modules/couriers/adapters/trax.adapter";
import { ManualCourierAdapter } from "./modules/couriers/adapters/manual.adapter";
import { CourierAdapterRegistry } from "./modules/couriers/courier-adapter.registry";
import { IntegrationsController } from "./modules/integrations/integrations.controller";
import { NativeDirectStoreAdapter } from "./modules/integrations/adapters/native.adapter";
import { ShopifyAdapter } from "./modules/integrations/adapters/shopify.adapter";
import { WooCommerceAdapter } from "./modules/integrations/adapters/woocommerce.adapter";
import { CustomHeadlessAdapter } from "./modules/integrations/adapters/custom-headless.adapter";
import { CommerceAdapterRegistry } from "./modules/integrations/commerce-adapter.registry";
import { PluginsAndEventsController } from "./modules/plugins/plugins-events.controller";
import { UploadsController } from "./modules/uploads/uploads.controller";
import { RealtimeController } from "./modules/realtime/realtime.controller";
import { HealthController } from "./modules/health/health.controller";

import { CrmAndOpsController } from "./modules/orders/crm-ops.controller";
import { CodRiskShieldService } from "./modules/orders/cod-risk-shield.service";
import { Phase3AnalyticsAndFinanceController } from "./modules/analytics/phase3-analytics.controller";
import { BillingController } from "./modules/billing/billing.controller";
import { PlatformAdminController } from "./modules/platform/platform-admin.controller";
import { StorefrontController } from "./modules/storefront/storefront.controller";
import { MessagingController } from "./modules/messaging/messaging.controller";
import { MessagingService } from "./modules/messaging/messaging.service";
import { RetentionBrandController } from "./modules/retention/retention-brand.controller";

@Module({
  imports: [CoreModule],
  controllers: [
    AuthController,
    WorkspacesController,
    CatalogController,
    InventoryController,
    OrdersController,
    CrmAndOpsController,
    AnalyticsController,
    Phase3AnalyticsAndFinanceController,
    FinanceController,
    CouriersController,
    DispatchRoutingController,
    IntegrationsController,
    PluginsAndEventsController,
    UploadsController,
    RealtimeController,
    BillingController,
    PlatformAdminController,
    StorefrontController,
    MessagingController,
    RetentionBrandController,
    HealthController,
  ],
  providers: [
    FinanceReportService,
    MessagingService,
    ProductAiService,
    CodRiskShieldService,
    // Courier Provider Adapters (DI Registry)
    PostExCourierAdapter,
    TcsCourierAdapter,
    LeopardsCourierAdapter,
    TraxCourierAdapter,
    ManualCourierAdapter,
    CourierAdapterRegistry,
    // E-Commerce Platform Adapters (DI Registry)
    NativeDirectStoreAdapter,
    ShopifyAdapter,
    WooCommerceAdapter,
    CustomHeadlessAdapter,
    CommerceAdapterRegistry,
  ],
})
export class AppModule {}
