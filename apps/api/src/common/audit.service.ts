import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { AppDb, DatabaseService } from "../db";
import { auditLogs } from "../db/schema";

export interface AuditEntryInput {
  workspaceId: string;
  storeId?: string | null;
  actorId?: string | null;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId: string;
  previousValue?: Record<string, unknown>;
  newValue?: Record<string, unknown>;
  note?: string;
  requestId?: string;
  ipAddress?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly dbService: DatabaseService) {}

  async log(entry: AuditEntryInput, tx?: AppDb): Promise<void> {
    const row = {
      workspaceId: entry.workspaceId,
      storeId: entry.storeId ?? null,
      actorId: entry.actorId ?? null,
      actorRole: entry.actorRole || "system",
      action: entry.action,
      entityType: entry.entityType,
      entityId: String(entry.entityId),
      previousValue: entry.previousValue || {},
      newValue: entry.newValue || {},
      note: entry.note ?? null,
      requestId: entry.requestId || randomUUID(),
      ipAddress: entry.ipAddress ?? null,
    };

    if (tx) {
      await tx.insert(auditLogs).values(row);
      return;
    }

    await this.dbService.withTenant(entry.workspaceId, async (tenantTx) => {
      await tenantTx.insert(auditLogs).values(row);
    });
  }
}
