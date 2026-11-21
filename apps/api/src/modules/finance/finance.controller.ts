import { randomUUID } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Get, Patch, Post, Query } from "@nestjs/common";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { fromMinorUnits, isDeliveredOrderStatus, toMinorUnits } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  courierAccounts,
  courierSettlements,
  financeAccounts,
  financeSettings,
  financeTransactions,
  inventoryLevels,
  marketingCampaigns,
  orderItems,
  orders,
  products,
  productVariants,
  settlementBatches,
  settlementBatchItems,
  supplierBills,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { CryptoService } from "../../common/crypto.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { buildStoreScopeCondition } from "../../common/tenant-scope";
import { CourierAdapterRegistry } from "../couriers/courier-adapter.registry";
import { FinanceReportService } from "./finance-report.service";

const ENTRY_DIRECTIONS: Record<string, "in" | "out"> = {
  business_expense: "out",
  inventory_purchase: "out",
  owner_withdrawal: "out",
  owner_investment: "in",
  supplier_payment: "out",
  courier_bank_receipt: "in",
  postex_bank_receipt: "in",
  customer_advance: "in",
  customer_refund: "out",
  other_income: "in",
  cash_reset: "out",
  transfer_in: "in",
  transfer_out: "out",
};

@Controller("api/v1/finance")
export class FinanceController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly adapterRegistry: CourierAdapterRegistry,
    private readonly reportService: FinanceReportService,
    private readonly redis: RedisService,
  ) {}

  @Get("overview")
  @RequirePermissions("finance:read")
  async getOverview(
    @CurrentTenant() tenant: TenantContext,
    @Query("period") periodQ?: string,
    @Query("from") fromDate?: string,
    @Query("to") toDate?: string,
    @Query("trend") trendQ?: string,
  ) {
    const includeTrend = trendQ === "1" || trendQ === "true";

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const varScope = buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);

      const txStoreFilter = tenant.storeId
        ? or(eq(financeTransactions.storeId, tenant.storeId), isNull(financeTransactions.storeId))
        : tenant.allowedStoreIds
          ? or(inArray(financeTransactions.storeId, tenant.allowedStoreIds), isNull(financeTransactions.storeId))
          : undefined;
      const campStoreFilter = tenant.storeId
        ? or(eq(marketingCampaigns.storeId, tenant.storeId), isNull(marketingCampaigns.storeId))
        : tenant.allowedStoreIds
          ? or(inArray(marketingCampaigns.storeId, tenant.allowedStoreIds), isNull(marketingCampaigns.storeId))
          : undefined;

      const [
        accounts,
        allTransactions,
        bills,
        campaigns,
        [settings],
        orderRows,
        settlementRows,
        prodRows,
        variantRows,
        levelRows,
      ] = await Promise.all([
        tx
          .select()
          .from(financeAccounts)
          .where(eq(financeAccounts.workspaceId, tenant.workspaceId))
          .orderBy(asc(financeAccounts.sortOrder), asc(financeAccounts.name)),
        tx
          .select()
          .from(financeTransactions)
          .where(and(eq(financeTransactions.workspaceId, tenant.workspaceId), txStoreFilter))
          .orderBy(desc(financeTransactions.occurredOn), desc(financeTransactions.createdAt)),
        tx
          .select()
          .from(supplierBills)
          .where(eq(supplierBills.workspaceId, tenant.workspaceId))
          .orderBy(asc(supplierBills.dueDate), desc(supplierBills.createdAt)),
        tx
          .select()
          .from(marketingCampaigns)
          .where(and(eq(marketingCampaigns.workspaceId, tenant.workspaceId), campStoreFilter))
          .orderBy(desc(marketingCampaigns.occurredOn)),
        tx
          .select()
          .from(financeSettings)
          .where(eq(financeSettings.workspaceId, tenant.workspaceId))
          .limit(1),
        tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)),
        tx.select().from(courierSettlements).where(eq(courierSettlements.workspaceId, tenant.workspaceId)),
        tx.select().from(products).where(prodScope),
        tx.select().from(productVariants).where(varScope),
        tx.select().from(inventoryLevels).where(levelScope),
      ]);

      const orderIds = orderRows.map((o) => o.id);
      const itemsRows = orderIds.length
        ? await tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
        : [];

      const { report, trend } = this.reportService.buildReport({
        currencyCode: tenant.storeCurrency,
        period: periodQ || "all",
        from: fromDate,
        to: toDate,
        includeTrend,
        accounts,
        allTransactions,
        bills,
        campaigns,
        settings: settings || null,
        orders: orderRows,
        orderItems: itemsRows,
        settlements: settlementRows,
        products: prodRows,
        variants: variantRows,
        levels: levelRows,
      });

      return {
        success: true,
        setupAvailable: true,
        currencyCode: tenant.storeCurrency,
        report,
        ...(trend ? { trend } : {}),
        // Backward-compatible top-level mirrors
        summary: {
          revenue: report.pnl.revenuePkr,
          cogs: report.pnl.cogsPkr,
          grossProfit: report.pnl.grossProfitPkr,
          expenses: report.pnl.operatingExpensesPkr,
          netProfit: report.pnl.netProfitPkr,
          totalCash: report.cash.availableCashPkr,
          deliveredOrdersCount: report.sales.deliveredOrders,
          totalOrdersCount: orderRows.length,
        },
        accounts: report.accounts,
        transactions: report.transactions,
        supplierBills: report.suppliers.bills,
        marketingCampaigns: report.marketing.campaigns,
        settings: settings || null,
      };
    });
  }

  @Get("transactions")
  @RequirePermissions("finance:read")
  async listTransactions(
    @CurrentTenant() tenant: TenantContext,
    @Query("from") fromDate?: string,
    @Query("to") toDate?: string,
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const txStoreFilter = tenant.storeId
        ? or(eq(financeTransactions.storeId, tenant.storeId), isNull(financeTransactions.storeId))
        : tenant.allowedStoreIds
          ? or(inArray(financeTransactions.storeId, tenant.allowedStoreIds), isNull(financeTransactions.storeId))
          : undefined;
      const rows = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.workspaceId, tenant.workspaceId),
            txStoreFilter,
            ...(fromDate ? [gte(financeTransactions.occurredOn, fromDate)] : []),
            ...(toDate ? [lte(financeTransactions.occurredOn, toDate)] : []),
          ),
        )
        .orderBy(desc(financeTransactions.occurredOn), desc(financeTransactions.createdAt))
        .limit(500);

      return {
        success: true,
        transactions: rows.map((t) => ({
          ...t,
          account_id: t.accountId,
          entry_type: t.entryType,
          cash_direction: t.cashDirection,
          occurred_on: t.occurredOn,
          amount: fromMinorUnits(t.amountMinor, t.currencyCode),
          amount_pkr: fromMinorUnits(t.amountMinor, t.currencyCode),
        })),
      };
    });
  }

  @Post("actions")
  @RequirePermissions("finance:write")
  async handleFinanceAction(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { action?: string; [key: string]: unknown },
  ) {
    const action = String(body.action || "record_transaction");
    const cur = String(body.currencyCode || tenant.storeCurrency);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      // 1. Add / Record single ledger entry
      if (action === "record_transaction" || action === "add_transaction") {
        const entry = ((body.entry && typeof body.entry === "object" ? body.entry : body) || {}) as Record<
          string,
          unknown
        >;
        const entryType = String(entry.entryType || entry.entry_type || "business_expense");
        const amountMinor = toMinorUnits(Number(entry.amount ?? entry.amountPkr ?? entry.amount_pkr ?? 0), cur);
        if (amountMinor <= 0) throw new BadRequestException("Amount must be greater than zero.");

        const direction =
          entry.cashDirection === "in" || entry.cashDirection === "out"
            ? entry.cashDirection
            : ENTRY_DIRECTIONS[entryType] || "out";

        const [created] = await tx
          .insert(financeTransactions)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId,
            accountId: entry.accountId ? String(entry.accountId) : null,
            entryType,
            cashDirection: direction,
            title: String(entry.title || entryType).slice(0, 200),
            category: String(entry.category || "Other").slice(0, 120),
            currencyCode: cur,
            amountMinor,
            occurredOn: String(entry.occurredOn || entry.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
            reference: String(entry.reference || "").slice(0, 160),
            counterparty: String(entry.counterparty || "").slice(0, 160),
            note: String(entry.note || "").slice(0, 500),
            source: "manual",
            supplierBillId: entry.supplierBillId ? String(entry.supplierBillId) : null,
            createdBy: tenant.userId,
          })
          .returning();

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "finance.transaction_created",
            entityType: "finance_transaction",
            entityId: created.id,
            newValue: { entryType, amountMinor, currencyCode: cur },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );
        return { success: true, transaction: created };
      }

      // 2. Double-entry Account Transfer
      if (action === "transfer") {
        const fromAccountId = String(body.fromAccountId || "").trim();
        const toAccountId = String(body.toAccountId || "").trim();
        const amountMinor = toMinorUnits(Number(body.amount ?? body.amountPkr ?? 0), cur);
        if (!fromAccountId || !toAccountId || fromAccountId === toAccountId) {
          throw new BadRequestException("Source and destination accounts must be different.");
        }
        if (amountMinor <= 0) throw new BadRequestException("Transfer amount must be greater than zero.");

        const [fromAcc, toAcc] = await Promise.all([
          tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.id, fromAccountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
            .limit(1)
            .then((r) => r[0]),
          tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.id, toAccountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
            .limit(1)
            .then((r) => r[0]),
        ]);
        if (!fromAcc || !toAcc) throw new BadRequestException("Invalid source or destination account.");

        const groupId = randomUUID();
        const occurredOn = String(body.occurredOn || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const title = String(body.title || "Account transfer").slice(0, 180);
        const reference = String(body.reference || "").slice(0, 160);

        const [outTx, inTx] = await tx
          .insert(financeTransactions)
          .values([
            {
              workspaceId: tenant.workspaceId,
              storeId: tenant.storeId,
              accountId: fromAcc.id,
              entryType: "transfer_out",
              cashDirection: "out",
              title: `${title} → ${toAcc.name}`,
              category: "Transfer",
              currencyCode: cur,
              amountMinor,
              occurredOn,
              reference,
              counterparty: toAcc.name,
              source: "transfer",
              transferGroupId: groupId,
              createdBy: tenant.userId,
            },
            {
              workspaceId: tenant.workspaceId,
              storeId: tenant.storeId,
              accountId: toAcc.id,
              entryType: "transfer_in",
              cashDirection: "in",
              title: `${title} ← ${fromAcc.name}`,
              category: "Transfer",
              currencyCode: cur,
              amountMinor,
              occurredOn,
              reference,
              counterparty: fromAcc.name,
              source: "transfer",
              transferGroupId: groupId,
              createdBy: tenant.userId,
            },
          ])
          .returning();

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "finance.transfer_completed",
            entityType: "finance_transfer",
            entityId: groupId,
            newValue: { from: fromAcc.name, to: toAcc.name, amountMinor },
            requestId: tenant.requestId,
          },
          tx,
        );
        return { success: true, transferGroupId: groupId, transactions: [outTx, inTx] };
      }

      // 3. Adjust Account Balance (Reconcile to actual or Update opening balance)
      if (action === "adjust_account_balance") {
        const accountId = String(body.accountId || "").trim();
        if (!accountId) throw new BadRequestException("accountId is required.");

        const [acc] = await tx
          .select()
          .from(financeAccounts)
          .where(and(eq(financeAccounts.id, accountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!acc) throw new BadRequestException("Finance account not found.");

        const mode = String(body.mode || "reconcile");
        if (mode === "opening") {
          const openingMinor = toMinorUnits(Number(body.openingBalance ?? body.openingBalancePkr ?? 0), acc.currencyCode);
          const [updated] = await tx
            .update(financeAccounts)
            .set({
              openingBalanceMinor: openingMinor,
              ...(body.holder !== undefined ? { holder: String(body.holder).slice(0, 120) } : {}),
              ...(body.note !== undefined ? { note: String(body.note).slice(0, 300) } : {}),
              updatedAt: new Date(),
            })
            .where(eq(financeAccounts.id, acc.id))
            .returning();
          return { success: true, account: updated };
        }

        // Reconcile mode: compute current balance and insert delta cash_reset entry
        const accTxns = await tx
          .select()
          .from(financeTransactions)
          .where(
            and(
              eq(financeTransactions.workspaceId, tenant.workspaceId),
              eq(financeTransactions.accountId, acc.id),
              eq(financeTransactions.voided, false),
            ),
          );
        const currentMinor =
          acc.openingBalanceMinor +
          accTxns.reduce((s, t) => s + (t.cashDirection === "in" ? t.amountMinor : -t.amountMinor), 0);
        const targetMinor = toMinorUnits(Number(body.targetBalance ?? body.targetBalancePkr ?? 0), acc.currencyCode);
        const diffMinor = targetMinor - currentMinor;

        if (diffMinor === 0) {
          return { success: true, adjusted: false };
        }

        const [adjTx] = await tx
          .insert(financeTransactions)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId,
            accountId: acc.id,
            entryType: "cash_reset",
            cashDirection: diffMinor > 0 ? "in" : "out",
            title: `Balance reconciliation — ${acc.name}`,
            category: "Balance Adjustment",
            currencyCode: acc.currencyCode,
            amountMinor: Math.abs(diffMinor),
            occurredOn: new Date().toISOString().slice(0, 10),
            note: String(body.note || "").slice(0, 400),
            source: "reconciliation",
            createdBy: tenant.userId,
          })
          .returning();

        return { success: true, adjusted: true, transaction: adjTx };
      }

      // 4. Edit Transaction
      if (action === "edit_transaction") {
        const txId = String(body.transactionId || body.id || "").trim();
        if (!txId) throw new BadRequestException("transactionId is required.");
        const patch = ((body.patch && typeof body.patch === "object" ? body.patch : body) || {}) as Record<
          string,
          unknown
        >;

        const [existing] = await tx
          .select()
          .from(financeTransactions)
          .where(and(eq(financeTransactions.id, txId), eq(financeTransactions.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existing) throw new BadRequestException("Transaction not found.");
        if (existing.voided) throw new BadRequestException("Voided transactions cannot be edited.");

        const nextAmountMinor =
          patch.amount !== undefined || patch.amountPkr !== undefined
            ? toMinorUnits(Number(patch.amount ?? patch.amountPkr), existing.currencyCode)
            : existing.amountMinor;
        if (nextAmountMinor <= 0) throw new BadRequestException("Amount must be greater than zero.");

        const now = new Date();
        const [updated] = await tx
          .update(financeTransactions)
          .set({
            ...(patch.accountId !== undefined ? { accountId: patch.accountId ? String(patch.accountId) : null } : {}),
            ...(patch.title !== undefined ? { title: String(patch.title).slice(0, 200) } : {}),
            ...(patch.category !== undefined ? { category: String(patch.category).slice(0, 120) } : {}),
            amountMinor: nextAmountMinor,
            ...(patch.occurredOn ? { occurredOn: String(patch.occurredOn).slice(0, 10) } : {}),
            ...(patch.counterparty !== undefined ? { counterparty: String(patch.counterparty).slice(0, 160) } : {}),
            ...(patch.reference !== undefined ? { reference: String(patch.reference).slice(0, 160) } : {}),
            ...(patch.note !== undefined ? { note: String(patch.note).slice(0, 500) } : {}),
            updatedAt: now,
          })
          .where(eq(financeTransactions.id, existing.id))
          .returning();

        // Keep paired transfer leg balanced when amount/date/reference/note changes
        if (existing.transferGroupId) {
          await tx
            .update(financeTransactions)
            .set({
              amountMinor: nextAmountMinor,
              ...(patch.occurredOn ? { occurredOn: String(patch.occurredOn).slice(0, 10) } : {}),
              ...(patch.reference !== undefined ? { reference: String(patch.reference).slice(0, 160) } : {}),
              ...(patch.note !== undefined ? { note: String(patch.note).slice(0, 500) } : {}),
              updatedAt: now,
            })
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.transferGroupId, existing.transferGroupId),
              ),
            );
        }

        return { success: true, transaction: updated };
      }

      // 5. Void Transaction (also voids paired transfer leg if transferGroupId exists)
      if (action === "void_transaction") {
        const txId = String(body.transactionId || body.id || "").trim();
        if (!txId) throw new BadRequestException("transactionId is required.");
        const [existing] = await tx
          .select()
          .from(financeTransactions)
          .where(and(eq(financeTransactions.id, txId), eq(financeTransactions.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existing) throw new BadRequestException("Transaction not found.");

        const now = new Date();
        if (existing.transferGroupId) {
          await tx
            .update(financeTransactions)
            .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.transferGroupId, existing.transferGroupId),
              ),
            );
        } else {
          await tx
            .update(financeTransactions)
            .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
            .where(eq(financeTransactions.id, existing.id));
        }

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "finance.transaction_voided",
            entityType: "finance_transaction",
            entityId: existing.id,
            newValue: { voided: true },
            requestId: tenant.requestId,
          },
          tx,
        );
        return { success: true, voided: true };
      }

      // 6. Bulk Assign Account to Unassigned Transactions
      if (action === "assign_account") {
        const accountId = String(body.accountId || "").trim();
        const txIds = Array.isArray(body.transactionIds) ? (body.transactionIds as string[]).filter(Boolean) : [];
        if (!accountId || !txIds.length) {
          throw new BadRequestException("accountId and transactionIds are required.");
        }
        await tx
          .update(financeTransactions)
          .set({ accountId, updatedAt: new Date() })
          .where(and(eq(financeTransactions.workspaceId, tenant.workspaceId), inArray(financeTransactions.id, txIds)));
        return { success: true, updatedCount: txIds.length };
      }

      // 7. Create Finance Account
      if (action === "create_account") {
        const name = String(body.name || "").trim();
        if (!name) throw new BadRequestException("Account name is required.");
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 48);
        const [acc] = await tx
          .insert(financeAccounts)
          .values({
            workspaceId: tenant.workspaceId,
            slug: `${slug}_${Date.now().toString(36).slice(-3)}`,
            name,
            kind: String(body.kind || "bank"),
            holder: String(body.holder || ""),
            currencyCode: cur,
            openingBalanceMinor: toMinorUnits(Number(body.openingBalance || 0), cur),
            note: String(body.note || ""),
          })
          .returning();
        return { success: true, account: acc };
      }

      // 8. Add / Create Supplier Bill (with optional initial payment ledger entry)
      if (action === "create_supplier_bill" || action === "add_supplier_bill") {
        const b = ((body.bill && typeof body.bill === "object" ? body.bill : body) || {}) as Record<string, unknown>;
        const supplierName = String(b.supplier || b.supplierName || "").trim();
        const totalMinor = toMinorUnits(Number(b.total ?? b.totalPkr ?? 0), cur);
        const paidMinor = toMinorUnits(Number(b.paid ?? b.paidPkr ?? 0), cur);
        if (!supplierName || totalMinor <= 0) {
          throw new BadRequestException("Supplier name and positive total are required.");
        }
        const billDate = String(b.billDate || new Date().toISOString().slice(0, 10)).slice(0, 10);

        const [bill] = await tx
          .insert(supplierBills)
          .values({
            workspaceId: tenant.workspaceId,
            supplierName,
            reference: String(b.reference || ""),
            currencyCode: cur,
            totalMinor,
            billDate,
            dueDate: b.dueDate ? String(b.dueDate).slice(0, 10) : null,
            note: String(b.note || ""),
            status: paidMinor >= totalMinor ? "paid" : "open",
          })
          .returning();

        if (paidMinor > 0) {
          await tx.insert(financeTransactions).values({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId,
            accountId: b.accountId ? String(b.accountId) : null,
            entryType: "supplier_payment",
            cashDirection: "out",
            title: `Supplier payment — ${supplierName}`,
            category: "Supplier Payment",
            currencyCode: cur,
            amountMinor: paidMinor,
            occurredOn: billDate,
            reference: String(b.reference || ""),
            counterparty: supplierName,
            supplierBillId: bill.id,
            source: "supplier_bill",
            createdBy: tenant.userId,
          });
        }
        return { success: true, bill };
      }

      // 9. Pay Supplier Bill
      if (action === "pay_supplier_bill") {
        const billId = String(body.billId || "").trim();
        const amountMinor = toMinorUnits(Number(body.amount ?? body.amountPkr ?? 0), cur);
        if (!billId || amountMinor <= 0) throw new BadRequestException("billId and positive payment amount required.");

        const [bill] = await tx
          .select()
          .from(supplierBills)
          .where(and(eq(supplierBills.id, billId), eq(supplierBills.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!bill) throw new BadRequestException("Supplier bill not found.");

        await tx.insert(financeTransactions).values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          accountId: body.accountId ? String(body.accountId) : null,
          entryType: "supplier_payment",
          cashDirection: "out",
          title: `Supplier payment — ${bill.supplierName}`,
          category: "Supplier Payment",
          currencyCode: bill.currencyCode,
          amountMinor,
          occurredOn: new Date().toISOString().slice(0, 10),
          reference: bill.reference,
          counterparty: bill.supplierName,
          supplierBillId: bill.id,
          source: "supplier_bill",
          createdBy: tenant.userId,
        });

        const billTxns = await tx
          .select()
          .from(financeTransactions)
          .where(
            and(
              eq(financeTransactions.workspaceId, tenant.workspaceId),
              eq(financeTransactions.supplierBillId, bill.id),
              eq(financeTransactions.voided, false),
            ),
          );
        const totalPaidMinor = billTxns.reduce((s, t) => s + t.amountMinor, 0);
        if (totalPaidMinor >= bill.totalMinor) {
          await tx.update(supplierBills).set({ status: "paid", updatedAt: new Date() }).where(eq(supplierBills.id, bill.id));
        }

        return { success: true, billId: bill.id, paidTotalMinor: totalPaidMinor };
      }

      // 10. Void Supplier Bill (and reverse linked payments)
      if (action === "void_supplier_bill") {
        const billId = String(body.billId || "").trim();
        if (!billId) throw new BadRequestException("billId is required.");
        const now = new Date();
        await tx
          .update(supplierBills)
          .set({ status: "voided", updatedAt: now })
          .where(and(eq(supplierBills.id, billId), eq(supplierBills.workspaceId, tenant.workspaceId)));
        await tx
          .update(financeTransactions)
          .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
          .where(
            and(
              eq(financeTransactions.workspaceId, tenant.workspaceId),
              eq(financeTransactions.supplierBillId, billId),
            ),
          );
        return { success: true, voided: true };
      }

      // 11. Add / Create Marketing Campaign (optionally deduct from Cash Ledger)
      if (action === "create_campaign" || action === "add_campaign") {
        const c = ((body.campaign && typeof body.campaign === "object" ? body.campaign : body) || {}) as Record<
          string,
          unknown
        >;
        const name = String(c.name || "").trim();
        if (!name) throw new BadRequestException("Campaign name is required.");
        const spendMinor = toMinorUnits(Number(c.spend ?? c.spendPkr ?? 0), cur);
        const salesMinor = toMinorUnits(Number(c.attributedSales ?? c.salesPkr ?? 0), cur);
        const occurredOn = String(c.occurredOn || new Date().toISOString().slice(0, 10)).slice(0, 10);

        const [campaign] = await tx
          .insert(marketingCampaigns)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId,
            name,
            platform: String(c.platform || "Meta Ads"),
            currencyCode: cur,
            spendMinor,
            attributedSalesMinor: salesMinor,
            newCustomers: Math.max(0, Number(c.newCustomers ?? c.customers ?? 0)),
            occurredOn,
            note: String(c.note || ""),
          })
          .returning();

        if (c.recordExpense && spendMinor > 0 && c.accountId) {
          await tx.insert(financeTransactions).values({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId,
            accountId: String(c.accountId),
            entryType: "business_expense",
            cashDirection: "out",
            title: `Ad spend — ${name}`,
            category: "Marketing / Ads",
            currencyCode: cur,
            amountMinor: spendMinor,
            occurredOn,
            counterparty: String(c.platform || "Meta Ads"),
            note: String(c.note || ""),
            source: "marketing_campaign",
            createdBy: tenant.userId,
          });
        }
        return { success: true, campaign };
      }

      // 12. Save / Update Finance Settings
      if (action === "update_settings" || action === "save_settings") {
        const s = ((body.settings && typeof body.settings === "object" ? body.settings : body) || {}) as Record<
          string,
          unknown
        >;
        const mktPct = s.marketingPercent ?? s.marketing_percent;
        const ownPct = s.ownerPercent ?? s.owner_percent;
        const fixedCosts = s.monthlyFixedCosts ?? s.monthly_fixed_costs_pkr;
        const lowCash = s.lowCashThreshold ?? s.low_cash_threshold_pkr;

        const [existing] = await tx
          .select()
          .from(financeSettings)
          .where(eq(financeSettings.workspaceId, tenant.workspaceId))
          .limit(1);

        const values = {
          ...(mktPct !== undefined ? { marketingPercent: String(Number(mktPct)) } : {}),
          ...(ownPct !== undefined ? { ownerPercent: String(Number(ownPct)) } : {}),
          ...(fixedCosts !== undefined ? { monthlyFixedCostsMinor: toMinorUnits(Number(fixedCosts), cur) } : {}),
          ...(lowCash !== undefined ? { lowCashThresholdMinor: toMinorUnits(Number(lowCash), cur) } : {}),
          updatedAt: new Date(),
        };

        const [saved] = existing
          ? await tx
              .update(financeSettings)
              .set(values)
              .where(eq(financeSettings.workspaceId, tenant.workspaceId))
              .returning()
          : await tx
              .insert(financeSettings)
              .values({ workspaceId: tenant.workspaceId, ...values })
              .returning();

        return { success: true, settings: saved };
      }

      // 13. Manual Order Payment Verification / Unverification
      if (action === "update_order_payment") {
        const orderId = String(body.orderId || "").trim();
        const mode = String(body.mode || "verify");
        if (!orderId) throw new BadRequestException("orderId is required.");

        const [order] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!order) throw new BadRequestException("Order not found.");

        if (mode === "unverify") {
          const now = new Date();
          await tx
            .update(orders)
            .set({
              paymentStatus: order.advancePaidMinor > 0 ? "Advance Pending Verification" : "COD pending",
              paymentProofStatus: "awaiting_payment",
              advanceVerifiedAt: null,
              updatedAt: now,
            })
            .where(eq(orders.id, order.id));
          await tx
            .update(financeTransactions)
            .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.orderId, order.id),
                eq(financeTransactions.entryType, "customer_advance"),
              ),
            );
          return { success: true, verified: false };
        }

        const nextPaymentStatus = String(body.paymentStatus || (order.codDueMinor === 0 ? "Paid" : "Payment Verified"));
        await tx
          .update(orders)
          .set({
            paymentStatus: nextPaymentStatus,
            paymentProofStatus: "Payment Verified",
            advanceVerifiedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));

        const amountToPost = order.advancePaidMinor > 0 ? order.advancePaidMinor : order.totalMinor;
        if (amountToPost > 0) {
          const [existingTx] = await tx
            .select()
            .from(financeTransactions)
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.orderId, order.id),
                eq(financeTransactions.entryType, "customer_advance"),
                eq(financeTransactions.voided, false),
              ),
            )
            .limit(1);

          if (!existingTx) {
            const targetAccountId = body.accountId
              ? String(body.accountId)
              : (
                  await tx
                    .select({ id: financeAccounts.id })
                    .from(financeAccounts)
                    .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
                    .limit(1)
                )[0]?.id || null;

            await tx.insert(financeTransactions).values({
              workspaceId: tenant.workspaceId,
              storeId: order.storeId,
              accountId: targetAccountId,
              entryType: "customer_advance",
              cashDirection: "in",
              title: `Advance verified — ${order.orderNumber}`,
              category: "Customer advance",
              currencyCode: order.currencyCode,
              amountMinor: amountToPost,
              occurredOn: new Date().toISOString().slice(0, 10),
              reference: order.paymentReference || "",
              counterparty: order.shippingSnapshot?.fullName || "",
              orderId: order.id,
              source: "order_advance",
              createdBy: tenant.userId,
            });
          }
        }
        return { success: true, verified: true };
      }

      // 14. Backfill COGS Snapshots & Unposted Verified Advances
      if (action === "backfill") {
        const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
        const [allOrders, allItems, allProds, activeTxns, [defaultAcc]] = await Promise.all([
          tx.select().from(orders).where(orderScope),
          tx.select().from(orderItems).where(eq(orderItems.workspaceId, tenant.workspaceId)),
          tx.select().from(products).where(eq(products.workspaceId, tenant.workspaceId)),
          tx
            .select()
            .from(financeTransactions)
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.entryType, "customer_advance"),
                eq(financeTransactions.voided, false),
              ),
            ),
          tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
            .orderBy(asc(financeAccounts.sortOrder))
            .limit(1),
        ]);

        const itemsByOrder = new Map<string, (typeof orderItems.$inferSelect)[]>();
        for (const it of allItems) itemsByOrder.set(it.orderId, [...(itemsByOrder.get(it.orderId) || []), it]);
        const prodCostMap = new Map(allProds.map((p) => [p.id, p.costTotalMinor]));
        const postedOrderIds = new Set(activeTxns.map((t) => t.orderId).filter(Boolean));

        const delivered = allOrders.filter((o) => isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus));
        let snapshotted = 0;
        for (const o of delivered) {
          if (o.cogsSnapshotMinor !== null && o.cogsSnapshotMinor !== undefined) continue;
          const lines = itemsByOrder.get(o.id) || [];
          const cogsMinor = lines.reduce((s, li) => {
            const unitCost = li.unitCostMinor > 0 ? li.unitCostMinor : li.productId ? prodCostMap.get(li.productId) || 0 : 0;
            return s + unitCost * li.quantity;
          }, 0);
          await tx
            .update(orders)
            .set({ cogsSnapshotMinor: cogsMinor, cogsSnapshotAt: new Date() })
            .where(eq(orders.id, o.id));
          snapshotted += 1;
        }

        const advanceOrders = allOrders.filter(
          (o) => o.advancePaidMinor > 0 && (o.advanceVerifiedAt || o.paymentStatus.toLowerCase().includes("verified") || o.paymentStatus.toLowerCase() === "paid"),
        );
        let recorded = 0;
        for (const o of advanceOrders) {
          if (postedOrderIds.has(o.id)) continue;
          await tx.insert(financeTransactions).values({
            workspaceId: tenant.workspaceId,
            storeId: o.storeId,
            accountId: defaultAcc?.id || null,
            entryType: "customer_advance",
            cashDirection: "in",
            title: `Advance synced — ${o.orderNumber}`,
            category: "Customer advance",
            currencyCode: o.currencyCode,
            amountMinor: o.advancePaidMinor,
            occurredOn: (o.advanceVerifiedAt || o.createdAt).toISOString().slice(0, 10),
            reference: o.paymentReference || "",
            counterparty: o.shippingSnapshot?.fullName || "",
            orderId: o.id,
            source: "backfill",
            createdBy: tenant.userId,
          });
          recorded += 1;
        }

        return {
          success: true,
          cogs: { delivered: delivered.length, snapshotted },
          advances: { scanned: advanceOrders.length, recorded },
        };
      }

      throw new BadRequestException(`Unknown finance action: ${action}`);
    });
  }

  @Patch("transactions")
  @RequirePermissions("finance:write")
  async voidTransaction(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { id?: string; voided?: boolean },
  ) {
    if (!body.id) throw new BadRequestException("Transaction id is required.");
    const nextVoided = body.voided !== false;
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.id, body.id!),
            eq(financeTransactions.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1);
      if (!existing) throw new BadRequestException("Transaction not found.");

      const now = new Date();
      const [updated] = await tx
        .update(financeTransactions)
        .set({
          voided: nextVoided,
          voidedAt: nextVoided ? now : null,
          voidedBy: nextVoided ? tenant.userId : null,
          updatedAt: now,
        })
        .where(
          existing.transferGroupId
            ? and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.transferGroupId, existing.transferGroupId),
              )
            : and(
                eq(financeTransactions.id, existing.id),
                eq(financeTransactions.workspaceId, tenant.workspaceId),
              ),
        )
        .returning();

      if (updated) {
        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "finance.transaction_voided",
            entityType: "finance_transaction",
            entityId: existing.id,
            newValue: { voided: updated.voided, transferGroupId: existing.transferGroupId || null },
            requestId: tenant.requestId,
          },
          tx,
        );
      }
      return { success: true, transaction: updated };
    });
  }

  // --- GENERALIZED COURIER COD SETTLEMENTS & BATCH RECONCILIATION ---

  @Get("settlements")
  @RequirePermissions("finance:read")
  async listSettlements(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [payments, batches, items] = await Promise.all([
        tx
          .select()
          .from(courierSettlements)
          .where(eq(courierSettlements.workspaceId, tenant.workspaceId))
          .orderBy(desc(courierSettlements.createdAt)),
        tx
          .select()
          .from(settlementBatches)
          .where(eq(settlementBatches.workspaceId, tenant.workspaceId))
          .orderBy(desc(settlementBatches.createdAt)),
        tx
          .select()
          .from(settlementBatchItems)
          .where(eq(settlementBatchItems.workspaceId, tenant.workspaceId)),
      ]);

      const cur = tenant.storeCurrency;
      const totalExpectedNetMinor = payments.reduce((s, p) => s + p.expectedNetMinor, 0);
      const bankReceivedMinor = batches
        .filter((b) => b.status !== "voided")
        .reduce((s, b) => s + b.bankReceivedMinor, 0);

      return {
        success: true,
        setupAvailable: true,
        currencyCode: cur,
        summary: {
          totalExpectedNet: fromMinorUnits(totalExpectedNetMinor, cur),
          bankReceived: fromMinorUnits(bankReceivedMinor, cur),
          outstanding: fromMinorUnits(Math.max(0, totalExpectedNetMinor - bankReceivedMinor), cur),
        },
        payments: payments.map((p) => ({
          ...p,
          invoicePayment: fromMinorUnits(p.invoicePaymentMinor, p.currencyCode),
          expectedNet: fromMinorUnits(p.expectedNetMinor, p.currencyCode),
        })),
        batches: batches.map((b) => ({
          ...b,
          cpr_number: b.batchNumber,
          bankReceived: fromMinorUnits(b.bankReceivedMinor, b.currencyCode),
          expectedBank: fromMinorUnits(b.expectedBankMinor, b.currencyCode),
        })),
        items,
      };
    });
  }

  @Post("settlements/reconcile")
  @RequirePermissions("finance:reconcile")
  async reconcileBatch(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      action?: string;
      batchId?: string;
      batchNumber?: string;
      cprNumber?: string;
      courierProvider?: string;
      bankReceived?: number;
      bankReceivedDate?: string;
      accountId?: string;
      notes?: string;
    },
  ) {
    // Action: sync settlements via configured CourierAdapterRegistry (external HTTP runs outside DB transaction)
    if (body.action === "sync") {
      const { accounts, trackedOrders } = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
        const accRows = await tx
          .select()
          .from(courierAccounts)
          .where(and(eq(courierAccounts.workspaceId, tenant.workspaceId), eq(courierAccounts.status, "active")));

        const ordRows = await tx
          .select()
          .from(orders)
          .where(buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant))
          .orderBy(desc(orders.createdAt))
          .limit(200);

        return { accounts: accRows, trackedOrders: ordRows };
      });

      const fetchedSettlements: Array<{
        order: typeof orders.$inferSelect;
        acc: typeof courierAccounts.$inferSelect;
        sett: NonNullable<Awaited<ReturnType<NonNullable<ReturnType<CourierAdapterRegistry["get"]>["fetchPaymentStatus"]>>>>;
      }> = [];
      const failed: Array<{ orderNumber: string; error: string }> = [];

      for (const o of trackedOrders) {
        if (!o.courierTrackingNumber) continue;
        const acc = accounts.find((a) => a.id === o.courierAccountId) || accounts.find((a) => a.provider === o.courierProvider);
        if (!acc) continue;
        const adapter = this.adapterRegistry.get(acc.provider);
        if (!adapter.fetchPaymentStatus) continue;
        try {
          const creds = acc.credentialsEncrypted
            ? this.crypto.decryptJson<Record<string, string>>(acc.credentialsEncrypted)
            : {};
          const sett = await adapter.fetchPaymentStatus(
            {
              workspaceId: tenant.workspaceId,
              courierAccountId: acc.id,
              provider: acc.provider as Parameters<typeof adapter.fetchPaymentStatus>[0]["provider"],
              apiBaseUrl: acc.apiBaseUrl,
              merchantId: acc.merchantId,
              pickupAddressCode: acc.pickupAddressCode,
              credentials: creds,
              settings: acc.settings,
            },
            o.courierTrackingNumber,
          );
          if (sett) {
            fetchedSettlements.push({ order: o, acc, sett });
          }
        } catch (err: unknown) {
          failed.push({
            orderNumber: o.orderNumber,
            error: err instanceof Error ? err.message : "Settlement sync error",
          });
        }
      }

      const synced = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
        let count = 0;
        for (const { order: o, acc, sett } of fetchedSettlements) {
          const expectedNetMinor = Math.max(
            0,
            sett.invoiceAmountMinor - sett.feeMinor - sett.taxMinor - sett.reversalFeeMinor - sett.reversalTaxMinor,
          );
          await tx
            .insert(courierSettlements)
            .values({
              workspaceId: tenant.workspaceId,
              orderId: o.id,
              courierAccountId: acc.id,
              courierProvider: acc.provider,
              orderNumber: o.orderNumber,
              trackingNumber: o.courierTrackingNumber!,
              courierStatus: sett.settled ? "Settled" : "Awaiting Settlement",
              currencyCode: o.currencyCode,
              invoicePaymentMinor: sett.invoiceAmountMinor,
              transactionTaxMinor: sett.taxMinor,
              transactionFeeMinor: sett.feeMinor,
              reversalTaxMinor: sett.reversalTaxMinor,
              reversalFeeMinor: sett.reversalFeeMinor,
              expectedNetMinor,
              courierSettled: sett.settled,
              settlementDate: sett.settlementDate ? new Date(sett.settlementDate) : null,
              cprNumber1: sett.batchReference || null,
              paymentStatus: sett.settled ? "settled" : "awaiting",
              lastSyncedAt: new Date(),
              rawResponse: sett.rawResponse,
            })
            .onConflictDoUpdate({
              target: courierSettlements.orderId,
              set: {
                courierStatus: sett.settled ? "Settled" : "Awaiting Settlement",
                invoicePaymentMinor: sett.invoiceAmountMinor,
                transactionTaxMinor: sett.taxMinor,
                transactionFeeMinor: sett.feeMinor,
                reversalTaxMinor: sett.reversalTaxMinor,
                reversalFeeMinor: sett.reversalFeeMinor,
                expectedNetMinor,
                courierSettled: sett.settled,
                cprNumber1: sett.batchReference || null,
                paymentStatus: sett.settled ? "settled" : "awaiting",
                lastSyncedAt: new Date(),
                rawResponse: sett.rawResponse,
                updatedAt: new Date(),
              },
            });
          count += 1;
        }
        return count;
      });

      if (synced > 0) {
        await this.redis.publishTenantEvent({
          id: tenant.requestId || randomUUID(),
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          type: "settlement.synced",
          payload: { action: "sync", synced, failedCount: failed.length },
          occurredAt: new Date().toISOString(),
        });
      }

      return { success: true, synced, failed };
    }

    const batchResult = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      // Action: void a settlement batch (also voids cashbook receipt and unlinks settlements)
      if (body.action === "void_batch" && body.batchId) {
        const [existingBatch] = await tx
          .select()
          .from(settlementBatches)
          .where(and(eq(settlementBatches.id, body.batchId), eq(settlementBatches.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existingBatch) throw new BadRequestException("Settlement batch not found.");

        const now = new Date();
        const [voided] = await tx
          .update(settlementBatches)
          .set({ status: "voided", voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
          .where(eq(settlementBatches.id, existingBatch.id))
          .returning();

        await tx
          .update(financeTransactions)
          .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
          .where(
            and(
              eq(financeTransactions.workspaceId, tenant.workspaceId),
              eq(financeTransactions.source, "settlement_batch"),
              eq(financeTransactions.reference, existingBatch.batchNumber),
              eq(financeTransactions.voided, false),
            ),
          );

        const batchItemRows = await tx
          .select({ settlementId: settlementBatchItems.settlementId })
          .from(settlementBatchItems)
          .where(
            and(
              eq(settlementBatchItems.workspaceId, tenant.workspaceId),
              eq(settlementBatchItems.batchId, existingBatch.id),
            ),
          );
        if (batchItemRows.length > 0) {
          await tx
            .update(courierSettlements)
            .set({ paymentStatus: "settled", updatedAt: now })
            .where(
              and(
                eq(courierSettlements.workspaceId, tenant.workspaceId),
                inArray(
                  courierSettlements.id,
                  batchItemRows.map((i) => i.settlementId),
                ),
              ),
            );
        }

        await tx
          .delete(settlementBatchItems)
          .where(
            and(
              eq(settlementBatchItems.workspaceId, tenant.workspaceId),
              eq(settlementBatchItems.batchId, existingBatch.id),
            ),
          );

        return { success: true, batch: voided };
      }

      // Default: record a reconciled settlement batch (guarded against double-reconciliation)
      const batchNumber = String(body.batchNumber || body.cprNumber || "").trim();
      if (!batchNumber) throw new BadRequestException("Batch / CPR number is required.");
      const cur = tenant.storeCurrency;
      const receivedMinor = toMinorUnits(Number(body.bankReceived || 0), cur);

      const lockedExisting = await tx.execute(
        sql`SELECT id, status FROM settlement_batches WHERE workspace_id = ${tenant.workspaceId} AND batch_number = ${batchNumber} LIMIT 1 FOR UPDATE`,
      );
      const existingRow = lockedExisting[0] as { id: string; status: string } | undefined;
      if (existingRow && (existingRow.status === "reconciled" || existingRow.status === "voided")) {
        throw new ConflictException(`Settlement batch "${batchNumber}" has already been ${existingRow.status}.`);
      }

      // Match courier_settlements referencing this CPR / batchNumber
      const matchingSettlements = await tx
        .select()
        .from(courierSettlements)
        .where(
          and(
            eq(courierSettlements.workspaceId, tenant.workspaceId),
            or(eq(courierSettlements.cprNumber1, batchNumber), eq(courierSettlements.cprNumber2, batchNumber)),
          ),
        );
      const expectedGrossMinor = matchingSettlements.reduce((s, p) => s + p.invoicePaymentMinor, 0);
      const expectedBankMinor = matchingSettlements.reduce((s, p) => s + p.expectedNetMinor, 0);

      const [batch] = existingRow
        ? await tx
            .update(settlementBatches)
            .set({
              courierProvider: String(body.courierProvider || "postex"),
              currencyCode: cur,
              expectedGrossMinor: expectedGrossMinor || undefined,
              expectedBankMinor: expectedBankMinor || undefined,
              bankReceivedMinor: receivedMinor,
              bankReceivedDate: body.bankReceivedDate || new Date().toISOString().slice(0, 10),
              status: receivedMinor > 0 ? "reconciled" : "open",
              notes: String(body.notes || ""),
              updatedAt: new Date(),
            })
            .where(eq(settlementBatches.id, existingRow.id))
            .returning()
        : await tx
            .insert(settlementBatches)
            .values({
              workspaceId: tenant.workspaceId,
              courierProvider: String(body.courierProvider || "postex"),
              batchNumber,
              currencyCode: cur,
              expectedGrossMinor,
              expectedBankMinor,
              bankReceivedMinor: receivedMinor,
              bankReceivedDate: body.bankReceivedDate || new Date().toISOString().slice(0, 10),
              status: receivedMinor > 0 ? "reconciled" : "open",
              notes: String(body.notes || ""),
            })
            .returning();

      if (matchingSettlements.length > 0) {
        await tx
          .delete(settlementBatchItems)
          .where(
            and(
              eq(settlementBatchItems.workspaceId, tenant.workspaceId),
              eq(settlementBatchItems.batchId, batch.id),
            ),
          );
        await tx.insert(settlementBatchItems).values(
          matchingSettlements.map((s) => ({
            workspaceId: tenant.workspaceId,
            batchId: batch.id,
            settlementId: s.id,
            expectedNetMinor: s.expectedNetMinor,
            allocatedReceivedMinor: s.expectedNetMinor,
            carriedForwardMinor: 0,
          })),
        );
        await tx
          .update(courierSettlements)
          .set({ paymentStatus: "reconciled", courierSettled: true, updatedAt: new Date() })
          .where(
            and(
              eq(courierSettlements.workspaceId, tenant.workspaceId),
              inArray(
                courierSettlements.id,
                matchingSettlements.map((s) => s.id),
              ),
            ),
          );
      }

      if (receivedMinor > 0) {
        const targetAccId =
          body.accountId ||
          (
            await tx
              .select({ id: financeAccounts.id })
              .from(financeAccounts)
              .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
              .limit(1)
          )[0]?.id ||
          null;

        await tx.insert(financeTransactions).values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          accountId: targetAccId,
          entryType: "courier_bank_receipt",
          cashDirection: "in",
          title: `Courier settlement payout — ${batchNumber}`,
          category: "Courier Payout",
          currencyCode: cur,
          amountMinor: receivedMinor,
          occurredOn: batch.bankReceivedDate || new Date().toISOString().slice(0, 10),
          reference: batchNumber,
          counterparty: String(body.courierProvider || "Courier"),
          source: "settlement_batch",
          createdBy: tenant.userId,
        });
      }

      return { success: true, batch };
    });

    await this.redis.publishTenantEvent({
      id: tenant.requestId || randomUUID(),
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId,
      type: "settlement.synced",
      payload: {
        action: body.action || "reconcile",
        batchId: batchResult.batch.id,
        batchNumber: batchResult.batch.batchNumber,
        status: batchResult.batch.status,
      },
      occurredAt: new Date().toISOString(),
    });

    return batchResult;
  }
}
