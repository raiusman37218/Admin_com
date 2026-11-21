import { BadRequestException, Injectable } from "@nestjs/common";
import { CourierProviderAdapter, CourierProviderType } from "@commerce-os/shared";
import { PostExCourierAdapter } from "./adapters/postex.adapter";
import { ManualCourierAdapter } from "./adapters/manual.adapter";

@Injectable()
export class CourierAdapterRegistry {
  private readonly adapters: Map<CourierProviderType, CourierProviderAdapter>;

  constructor(
    postex: PostExCourierAdapter,
    manual: ManualCourierAdapter,
  ) {
    this.adapters = new Map<CourierProviderType, CourierProviderAdapter>([
      [postex.provider, postex],
      [manual.provider, manual],
    ]);
  }

  get(provider: string): CourierProviderAdapter {
    const adapter = this.adapters.get(provider as CourierProviderType);
    if (!adapter) {
      throw new BadRequestException(
        `Courier adapter '${provider}' is not enabled yet. Register an adapter implementing CourierProviderAdapter.`,
      );
    }
    return adapter;
  }

  listAvailable() {
    return [...this.adapters.values()].map((a) => ({
      provider: a.provider,
      displayName: a.displayName,
      capabilities: a.capabilities,
    }));
  }
}
