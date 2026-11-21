export type RealtimeEventType =
  | "order.created"
  | "order.updated"
  | "order.deleted"
  | "catalog.updated"
  | "inventory.updated"
  | "courier.synced"
  | "settlement.synced"
  | "integration.synced"
  | "pixel.event"
  | "notification.created";

export interface RealtimeTenantEvent {
  id: string;
  workspaceId: string;
  storeId?: string | null;
  userId?: string | null;
  type: RealtimeEventType;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export const QUEUE_NAMES = {
  COURIER_SYNC: "courier-sync",
  COMMERCE_SYNC: "commerce-sync",
  OUTBOUND_WEBHOOKS: "outbound-webhooks",
  NOTIFICATIONS: "notifications",
  MAINTENANCE: "maintenance",
} as const;
