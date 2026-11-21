import { BadRequestException, Injectable } from "@nestjs/common";
import { CommercePlatformAdapter, CommercePlatformType } from "@commerce-os/shared";
import { NativeDirectStoreAdapter } from "./adapters/native.adapter";
import { ShopifyAdapter } from "./adapters/shopify.adapter";
import { WooCommerceAdapter } from "./adapters/woocommerce.adapter";
import { CustomHeadlessAdapter } from "./adapters/custom-headless.adapter";

@Injectable()
export class CommerceAdapterRegistry {
  private readonly adapters: Map<CommercePlatformType, CommercePlatformAdapter>;

  constructor(
    nativeAdapter: NativeDirectStoreAdapter,
    shopifyAdapter: ShopifyAdapter,
    wooAdapter: WooCommerceAdapter,
    customAdapter: CustomHeadlessAdapter,
  ) {
    this.adapters = new Map<CommercePlatformType, CommercePlatformAdapter>([
      [nativeAdapter.platform, nativeAdapter],
      [shopifyAdapter.platform, shopifyAdapter],
      [wooAdapter.platform, wooAdapter],
      [customAdapter.platform, customAdapter],
    ]);
  }

  get(platform: string): CommercePlatformAdapter {
    const found = this.adapters.get(platform as CommercePlatformType);
    if (!found) {
      throw new BadRequestException(`Unsupported commerce platform adapter: ${platform}`);
    }
    return found;
  }

  listSupported() {
    return [...this.adapters.values()].map((adapter) => ({
      platform: adapter.platform,
      displayName: adapter.displayName,
      capabilities: adapter.capabilities,
    }));
  }
}
