import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  APIError,
  AuthenticationError,
  BadRequestError,
  TypeSafeClient,
  TypeSafeError,
  choice,
  noul,
  score,
  type Fetch,
} from "@typesafe-ai/sdk";
import { fromMinorUnits, isDeliveredOrderStatus, isReturnedOrderStatus } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import { codVerifications, customers, orderItems, orders } from "../../db/schema";
import { resolveTypeSafeConfig } from "../catalog/product-ai.service";

export const COD_RECOMMENDED_ACTIONS = {
  auto_confirm:
    "Address has clear street/house/sector details and buyer profile looks genuine — safe to confirm and dispatch",
  ask_landmark_on_whatsapp:
    "Buyer looks genuine, but street address lacks house number, street/block, or nearby landmark — request landmark on WhatsApp before dispatch",
  call_to_verify:
    "Moderate ambiguity, first-time high-value COD, or duplicate signal — call buyer to verbally verify order intent",
  require_advance_payment:
    "High RTO risk, remote delivery zone, very large COD amount, or prior RTO history — request partial advance deposit before shipping",
  hold_fake_order:
    "Strong signs of fake/prank/test buyer data, gibberish address/phone, or blocked repeat-RTO offender — hold and do not dispatch",
} as const;

export type CodRecommendedAction = keyof typeof COD_RECOMMENDED_ACTIONS;

const RTO_RUBRIC = [
  "Low risk — complete street/house address and trustworthy buyer signals",
  "Moderate risk — minor address ambiguity or unverified first-time COD buyer",
  "High risk — vague address, large COD exposure, or prior return/RTO signals",
  "Critical risk — fake/prank inputs, undeliverable address, or repeat-RTO buyer",
] as const;

export interface CodEvaluationInput {
  orderNumber: string;
  currencyCode: string;
  totalAmount: number;
  codDueAmount: number;
  advancePaidAmount: number;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  postalCode?: string;
  countryCode?: string;
  notes?: string;
  itemsSummary: Array<{ title: string; quantity: number; sku?: string }>;
  priorDeliveredCount: number;
  priorRtoCount: number;
  isBlockedCustomer: boolean;
  isSuspectedDuplicate48h: boolean;
}

export interface JevCodAssessment {
  ok: boolean;
  configured: boolean;
  provider: "typesafe-jev";
  model: string;
  evaluatedAt: string;
  message?: string;
  riskScore?: number; // 0..100 calibrated composite score
  riskLevel?: "low" | "medium" | "high" | "critical";
  jevRubricScore?: number; // 0..3 continuous rubric expectation
  confidence?: number;
  vagueAddressProbability?: number;
  isVagueAddress?: boolean;
  fakeOrderProbability?: number;
  isSuspiciousFake?: boolean;
  remoteAreaProbability?: number;
  isRemoteArea?: boolean;
  recommendedAction?: CodRecommendedAction;
  recommendedActionLabel?: string;
  actionConfidence?: number;
  reasons?: string[];
}

export const ACTION_LABELS: Record<CodRecommendedAction, string> = {
  auto_confirm: "Safe to Confirm",
  ask_landmark_on_whatsapp: "Ask Landmark on WhatsApp",
  call_to_verify: "Call to Verify",
  require_advance_payment: "Request Partial Advance",
  hold_fake_order: "Hold — Likely Fake / High RTO",
};

function normalizePhoneTail(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D+/g, "");
  if (digits.length < 7) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

@Injectable()
export class CodRiskShieldService {
  private customFetch?: Fetch;

  constructor(@Optional() private readonly dbService?: DatabaseService) {}

  static createForTest(customFetch: Fetch, dbService?: DatabaseService): CodRiskShieldService {
    const svc = new CodRiskShieldService(dbService);
    svc.customFetch = customFetch;
    return svc;
  }

  async evaluateCodOrderState(input: CodEvaluationInput): Promise<JevCodAssessment> {
    const cfg = resolveTypeSafeConfig();
    const nowIso = new Date().toISOString();

    if (!cfg.apiKey) {
      return {
        ok: false,
        configured: false,
        provider: "typesafe-jev",
        model: cfg.defaultModel,
        evaluatedAt: nowIso,
        message: "Add TYPESAFE_API_KEY to .env to activate TypeSafe Jev COD Risk Shield.",
      };
    }

    const client = new TypeSafeClient({
      apiKey: cfg.apiKey,
      ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
      defaultModel: cfg.defaultModel,
      timeout: 15000,
      ...(this.customFetch ? { fetch: this.customFetch } : {}),
    });

    try {
      const result = await client.systemOne({
        state: {
          orderNumber: input.orderNumber,
          paymentType: "Cash on Delivery (COD)",
          currency: input.currencyCode,
          totalOrderAmount: input.totalAmount,
          codAmountToCollectOnDelivery: input.codDueAmount,
          advanceAlreadyPaid: input.advancePaidAmount,
          buyer: {
            fullName: input.customerName,
            phone: input.customerPhone,
            email: input.customerEmail || "",
            priorDeliveredOrders: input.priorDeliveredCount,
            priorRtoOrReturnedOrders: input.priorRtoCount,
            isBlockedInCrm: input.isBlockedCustomer,
            hasDuplicateOrderWithin48Hours: input.isSuspectedDuplicate48h,
          },
          deliveryAddress: {
            streetLine1: input.addressLine1,
            streetLine2: input.addressLine2 || "",
            city: input.city,
            postalCode: input.postalCode || "",
            countryCode: input.countryCode || "",
          },
          items: input.itemsSummary,
          orderNotes: input.notes || "",
        },
        questions: {
          vagueAddress: noul(
            "Is the street delivery address vague, incomplete, or missing specific house/flat/street/sector/landmark details needed by a courier rider?",
          ),
          fakeOrPrank: noul(
            "Does the buyer name, phone number, address, or order pattern look fake, test/prank data, keyboard-mashed, or deceptive?",
          ),
          remoteArea: noul(
            "Does the delivery address indicate a remote village, chak, goth, rural tehsil, or out-of-city-limits zone with elevated courier RTO rates?",
          ),
          rtoRubric: score(
            "Rate the overall Return-to-Origin (RTO) and non-delivery risk of this Cash-on-Delivery order.",
            RTO_RUBRIC,
          ),
          recommendedAction: choice(
            "What operational verification step should the merchant take before booking a courier AWB?",
            COD_RECOMMENDED_ACTIONS,
          ),
        },
      });

      const vagueProb = Number(result.answers.vagueAddress.noul ?? 0);
      const fakeProb = Number(result.answers.fakeOrPrank.noul ?? 0);
      const remoteProb = Number(result.answers.remoteArea.noul ?? 0);
      const rubricScore = Number(result.answers.rtoRubric.score ?? 0); // 0..3
      const rubricConfidence = Number(result.answers.rtoRubric.confidence ?? 0);
      const recAction = result.answers.recommendedAction.choice;
      const actionConfidence = Number(result.answers.recommendedAction.confidence ?? 0);

      // Calibrated 0..100 score combining Jev's continuous rubric (0..3 -> 0..100) + hard fraud/RTO signals
      let compositeScore = Math.round((Math.max(0, Math.min(3, rubricScore)) / 3) * 100);
      if (vagueProb >= 0.65) compositeScore = Math.max(compositeScore, 52);
      if (fakeProb >= 0.65) compositeScore = Math.max(compositeScore, 80);
      if (input.priorRtoCount > 0) compositeScore = Math.min(100, compositeScore + 15);
      if (input.isSuspectedDuplicate48h) compositeScore = Math.min(100, compositeScore + 15);
      if (input.isBlockedCustomer) compositeScore = Math.max(compositeScore, 92);
      if (input.priorDeliveredCount >= 2 && input.priorRtoCount === 0 && fakeProb < 0.3 && vagueProb < 0.4) {
        compositeScore = Math.max(5, compositeScore - 12);
      }
      compositeScore = Math.max(0, Math.min(100, compositeScore));

      const riskLevel: "low" | "medium" | "high" | "critical" =
        compositeScore >= 78
          ? "critical"
          : compositeScore >= 55
            ? "high"
            : compositeScore >= 28
              ? "medium"
              : "low";

      const reasons: string[] = [];
      if (fakeProb >= 0.55) {
        reasons.push(`Jev AI: Suspicious/fake buyer or address pattern (${Math.round(fakeProb * 100)}%)`);
      }
      if (vagueProb >= 0.55) {
        reasons.push(`Jev AI: Incomplete/vague street address (${Math.round(vagueProb * 100)}%)`);
      }
      if (remoteProb >= 0.6) {
        reasons.push(`Jev AI: Remote/rural delivery zone (${Math.round(remoteProb * 100)}%)`);
      }
      if (input.priorRtoCount > 0) {
        reasons.push(`${input.priorRtoCount} prior RTO/returned order(s)`);
      }
      if (input.isSuspectedDuplicate48h) {
        reasons.push("Duplicate phone order within 48h");
      }
      if (input.isBlockedCustomer) {
        reasons.push("Customer is on Blocked list");
      }
      if (reasons.length === 0) {
        reasons.push(`Jev AI verified: ${ACTION_LABELS[recAction]}`);
      }

      return {
        ok: true,
        configured: true,
        provider: "typesafe-jev",
        model: result.model || cfg.defaultModel,
        evaluatedAt: nowIso,
        riskScore: compositeScore,
        riskLevel,
        jevRubricScore: Number(rubricScore.toFixed(3)),
        confidence: Number(rubricConfidence.toFixed(4)),
        vagueAddressProbability: Number(vagueProb.toFixed(4)),
        isVagueAddress: vagueProb >= 0.55,
        fakeOrderProbability: Number(fakeProb.toFixed(4)),
        isSuspiciousFake: fakeProb >= 0.55,
        remoteAreaProbability: Number(remoteProb.toFixed(4)),
        isRemoteArea: remoteProb >= 0.6,
        recommendedAction: recAction,
        recommendedActionLabel: ACTION_LABELS[recAction],
        actionConfidence: Number(actionConfidence.toFixed(4)),
        reasons,
      };
    } catch (err: unknown) {
      if (err instanceof AuthenticationError) {
        throw new BadRequestException(
          "TypeSafe API authentication failed. Please verify TYPESAFE_API_KEY in your .env file.",
        );
      }
      if (err instanceof BadRequestError) {
        throw new BadRequestException(`TypeSafe Jev rejected COD risk request: ${err.message}`);
      }
      if (err instanceof APIError) {
        throw new BadRequestException(`TypeSafe Jev API error (HTTP ${err.status}): ${err.message}`);
      }
      if (err instanceof TypeSafeError) {
        throw new BadRequestException(`TypeSafe SDK error: ${err.message}`);
      }
      throw err;
    }
  }

  /**
   * Loads an order in tenant RLS context, evaluates it with Jev System One, and persists
   * the assessment to both `orders.paymentSnapshot.jevCodShield` and `cod_verifications`.
   */
  async scanAndPersistOrder(workspaceId: string, orderId: string): Promise<JevCodAssessment> {
    if (!this.dbService) {
      throw new BadRequestException("DatabaseService is required for persistent order scanning.");
    }

    const evalPayload = await this.dbService.withTenant(workspaceId, async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, workspaceId)))
        .limit(1);

      if (!order) {
        throw new NotFoundException("Order not found.");
      }

      const [items, recentOrders, cust] = await Promise.all([
        tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)),
        tx
          .select()
          .from(orders)
          .where(and(eq(orders.workspaceId, workspaceId), eq(orders.storeId, order.storeId), isNull(orders.archivedAt)))
          .orderBy(desc(orders.createdAt))
          .limit(250),
        order.customerId
          ? tx
              .select()
              .from(customers)
              .where(and(eq(customers.id, order.customerId), eq(customers.workspaceId, workspaceId)))
              .limit(1)
              .then((r) => r[0] || null)
          : Promise.resolve(null),
      ]);

      const snap = order.shippingSnapshot || {};
      const phoneKey = normalizePhoneTail(snap.phone || cust?.phone);
      const custHistory = recentOrders.filter(
        (cand) =>
          cand.id !== order.id &&
          ((order.customerId && cand.customerId === order.customerId) ||
            (phoneKey && normalizePhoneTail(cand.shippingSnapshot?.phone) === phoneKey)),
      );

      const priorDeliveredCount = custHistory.filter((c) =>
        isDeliveredOrderStatus(c.orderStatus, c.courierNormalizedStatus),
      ).length;
      const priorRtoCount = custHistory.filter((c) =>
        isReturnedOrderStatus(c.orderStatus, c.courierNormalizedStatus),
      ).length;
      const isSuspectedDuplicate48h = Boolean(
        phoneKey &&
          custHistory.some(
            (c) =>
              c.orderStatus !== "cancelled" &&
              Math.abs(c.createdAt.getTime() - order.createdAt.getTime()) <= 48 * 3600000,
          ),
      );

      const cur = order.currencyCode || "USD";
      return {
        order,
        isSuspectedDuplicate48h,
        input: {
          orderNumber: order.orderNumber,
          currencyCode: cur,
          totalAmount: fromMinorUnits(order.totalMinor, cur),
          codDueAmount: fromMinorUnits(order.codDueMinor || order.totalMinor, cur),
          advancePaidAmount: fromMinorUnits(order.advancePaidMinor, cur),
          customerName: snap.fullName || cust?.fullName || "Guest Buyer",
          customerPhone: snap.phone || cust?.phone || "",
          customerEmail: snap.email || cust?.email || "",
          addressLine1: snap.line1 || "",
          addressLine2: snap.line2 || "",
          city: snap.city || cust?.city || "",
          postalCode: snap.postalCode || "",
          countryCode: snap.countryCode || cust?.countryCode || "",
          notes: order.internalNotes || "",
          itemsSummary: items.map((it) => ({
            title: it.title,
            quantity: it.quantity,
            sku: it.sku,
          })),
          priorDeliveredCount,
          priorRtoCount,
          isBlockedCustomer: Boolean(cust?.isBlocked),
          isSuspectedDuplicate48h,
        } satisfies CodEvaluationInput,
      };
    });

    const assessment = await this.evaluateCodOrderState(evalPayload.input);
    if (!assessment.ok) {
      return assessment;
    }

    await this.dbService.withTenant(workspaceId, async (tx) => {
      const [freshOrder] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, workspaceId)))
        .limit(1);
      if (!freshOrder) return;

      const prevSnap = (freshOrder.paymentSnapshot || {}) as Record<string, unknown>;
      await tx
        .update(orders)
        .set({
          paymentSnapshot: {
            ...prevSnap,
            jevCodShield: assessment,
          },
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, workspaceId)));

      const [existingVer] = await tx
        .select()
        .from(codVerifications)
        .where(eq(codVerifications.orderId, orderId))
        .limit(1);

      if (existingVer) {
        await tx
          .update(codVerifications)
          .set({
            riskScore: assessment.riskScore ?? existingVer.riskScore,
            riskReasons: assessment.reasons ?? existingVer.riskReasons,
            isSuspectedDuplicate: evalPayload.isSuspectedDuplicate48h,
            updatedAt: new Date(),
          })
          .where(eq(codVerifications.id, existingVer.id));
      } else {
        await tx.insert(codVerifications).values({
          workspaceId,
          storeId: freshOrder.storeId,
          orderId: freshOrder.id,
          customerId: freshOrder.customerId ?? null,
          status:
            freshOrder.codConfirmationStatus === "confirmed"
              ? "confirmed"
              : freshOrder.orderStatus === "cancelled"
                ? "rejected"
                : "pending",
          riskScore: assessment.riskScore ?? 0,
          riskReasons: assessment.reasons ?? [],
          isSuspectedDuplicate: evalPayload.isSuspectedDuplicate48h,
        });
      }
    });

    return assessment;
  }
}
