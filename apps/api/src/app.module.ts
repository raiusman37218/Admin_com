import { Module } from "@nestjs/common";
import { CoreModule } from "./common/core.module";
import { AuthController } from "./modules/auth/auth.controller";
import { WorkspacesController } from "./modules/workspaces/workspaces.controller";
import { CatalogController } from "./modules/catalog/catalog.controller";
import { InventoryController } from "./modules/inventory/inventory.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { AnalyticsController } from "./modules/analytics/analytics.controller";
import { FinanceController } from "./modules/finance/finance.controller";
import { FinanceReportService } from "./modules/finance/finance-report.service";
import { CouriersController } from "./modules/couriers/couriers.controller";
import { PostExCourierAdapter } from "./modules/couriers/adapters/postex.adapter";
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
import { Phase3AnalyticsAndFinanceController } from "./modules/analytics/phase3-analytics.controller";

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
    IntegrationsController,
    PluginsAndEventsController,
    UploadsController,
    RealtimeController,
    HealthController,
  ],
  providers: [
    FinanceReportService,
    // Courier Provider Adapters (DI Registry)
    PostExCourierAdapter,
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
