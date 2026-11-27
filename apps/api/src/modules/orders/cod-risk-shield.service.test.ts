import assert from "node:assert/strict";
import test from "node:test";
import { CodRiskShieldService } from "./cod-risk-shield.service";

test("CodRiskShieldService evaluates genuine COD order as low risk and auto_confirm", async () => {
  const prevKey = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "ts_live_unit_test_cod_shield_key_12345";

  const mockFetch = async (): Promise<Response> => {
    const body = {
      model: "jev-1.13.0",
      answers: {
        vagueAddress: { type: "noul", noul: 0.08 },
        fakeOrPrank: { type: "noul", noul: 0.03 },
        remoteArea: { type: "noul", noul: 0.05 },
        rtoRubric: {
          type: "score",
          score: 0.24,
          confidence: 0.93,
          legend: { "0": "Low", "1": "Moderate", "2": "High", "3": "Critical" },
          probabilities: { "0": 0.82, "1": 0.14, "2": 0.03, "3": 0.01 },
        },
        recommendedAction: {
          type: "choice",
          choice: "auto_confirm",
          confidence: 0.91,
          probabilities: {
            auto_confirm: 0.84,
            ask_landmark_on_whatsapp: 0.08,
            call_to_verify: 0.05,
            require_advance_payment: 0.02,
            hold_fake_order: 0.01,
          },
        },
      },
      usage: { input_tokens: 280, output_tokens: 0 },
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const svc = CodRiskShieldService.createForTest(mockFetch);
    const res = await svc.evaluateCodOrderState({
      orderNumber: "ORD-1001",
      currencyCode: "PKR",
      totalAmount: 4850,
      codDueAmount: 4850,
      advancePaidAmount: 0,
      customerName: "Ayesha Tariq",
      customerPhone: "+923001234567",
      addressLine1: "House 14-B, Street 6, DHA Phase 5",
      city: "Lahore",
      countryCode: "PK",
      itemsSummary: [{ title: "Emerald Silk Kurti", quantity: 1, sku: "ESK-01" }],
      priorDeliveredCount: 3,
      priorRtoCount: 0,
      isBlockedCustomer: false,
      isSuspectedDuplicate48h: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.configured, true);
    assert.equal(res.riskLevel, "low");
    assert.ok((res.riskScore ?? 100) < 28);
    assert.equal(res.recommendedAction, "auto_confirm");
    assert.equal(res.recommendedActionLabel, "Safe to Confirm");
    assert.equal(res.isVagueAddress, false);
    assert.equal(res.isSuspiciousFake, false);
  } finally {
    if (prevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = prevKey;
  }
});

test("CodRiskShieldService flags vague address for WhatsApp landmark follow-up and fake/repeat-RTO orders as critical", async () => {
  const prevKey = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "ts_live_unit_test_cod_shield_key_12345";

  const mockVagueFetch = async (): Promise<Response> =>
    new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers: {
          vagueAddress: { type: "noul", noul: 0.88 },
          fakeOrPrank: { type: "noul", noul: 0.14 },
          remoteArea: { type: "noul", noul: 0.2 },
          rtoRubric: {
            type: "score",
            score: 1.75,
            confidence: 0.89,
            legend: { "0": "Low", "1": "Moderate", "2": "High", "3": "Critical" },
            probabilities: { "0": 0.05, "1": 0.3, "2": 0.5, "3": 0.15 },
          },
          recommendedAction: {
            type: "choice",
            choice: "ask_landmark_on_whatsapp",
            confidence: 0.87,
            probabilities: {
              auto_confirm: 0.05,
              ask_landmark_on_whatsapp: 0.72,
              call_to_verify: 0.15,
              require_advance_payment: 0.05,
              hold_fake_order: 0.03,
            },
          },
        },
        usage: { input_tokens: 260, output_tokens: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const mockFakeFetch = async (): Promise<Response> =>
    new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers: {
          vagueAddress: { type: "noul", noul: 0.92 },
          fakeOrPrank: { type: "noul", noul: 0.95 },
          remoteArea: { type: "noul", noul: 0.1 },
          rtoRubric: {
            type: "score",
            score: 2.85,
            confidence: 0.96,
            legend: { "0": "Low", "1": "Moderate", "2": "High", "3": "Critical" },
            probabilities: { "0": 0.01, "1": 0.02, "2": 0.08, "3": 0.89 },
          },
          recommendedAction: {
            type: "choice",
            choice: "hold_fake_order",
            confidence: 0.95,
            probabilities: {
              auto_confirm: 0.01,
              ask_landmark_on_whatsapp: 0.02,
              call_to_verify: 0.03,
              require_advance_payment: 0.04,
              hold_fake_order: 0.9,
            },
          },
        },
        usage: { input_tokens: 260, output_tokens: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    const vagueSvc = CodRiskShieldService.createForTest(mockVagueFetch);
    const vagueRes = await vagueSvc.evaluateCodOrderState({
      orderNumber: "ORD-1002",
      currencyCode: "PKR",
      totalAmount: 6500,
      codDueAmount: 6500,
      advancePaidAmount: 0,
      customerName: "Bilal Ahmed",
      customerPhone: "03219876543",
      addressLine1: "Near Main Bazar",
      city: "Multan",
      itemsSummary: [{ title: "2-Piece Lawn Suit", quantity: 1 }],
      priorDeliveredCount: 0,
      priorRtoCount: 0,
      isBlockedCustomer: false,
      isSuspectedDuplicate48h: false,
    });

    assert.equal(vagueRes.isVagueAddress, true);
    assert.equal(vagueRes.recommendedAction, "ask_landmark_on_whatsapp");
    assert.ok((vagueRes.riskScore ?? 0) >= 52);

    const fakeSvc = CodRiskShieldService.createForTest(mockFakeFetch);
    const fakeRes = await fakeSvc.evaluateCodOrderState({
      orderNumber: "ORD-1003",
      currencyCode: "PKR",
      totalAmount: 22000,
      codDueAmount: 22000,
      advancePaidAmount: 0,
      customerName: "asdfgh qwert",
      customerPhone: "03000000000",
      addressLine1: "xyz 123",
      city: "Karachi",
      itemsSummary: [{ title: "Luxury Formal Suit", quantity: 3 }],
      priorDeliveredCount: 0,
      priorRtoCount: 2,
      isBlockedCustomer: false,
      isSuspectedDuplicate48h: true,
    });

    assert.equal(fakeRes.isSuspiciousFake, true);
    assert.equal(fakeRes.riskLevel, "critical");
    assert.equal(fakeRes.recommendedAction, "hold_fake_order");
    assert.ok((fakeRes.riskScore ?? 0) >= 90);
  } finally {
    if (prevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = prevKey;
  }
});
