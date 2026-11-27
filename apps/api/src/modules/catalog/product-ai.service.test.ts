import assert from "node:assert/strict";
import test from "node:test";
import { FASHION_COLOR_CATALOG, ProductAiService } from "./product-ai.service";

// Minimal valid 1x1 JPEG bytes (SOI FF D8 FF E0 ...)
const MINIMAL_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]).toString("base64");

test("ProductAiService returns graceful unconfigured response when TYPESAFE_API_KEY is unset", async () => {
  const prevKey = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "";
  process.env.TYPESAFE_DISABLE_DISK_RELOAD = "1";
  try {
    const svc = new ProductAiService();
    const res = await svc.detectProductAttributes({
      imageBase64: MINIMAL_JPEG_BASE64,
      title: "Emerald Silk Kurti",
    });
    assert.equal(res.ok, false);
    assert.equal(res.configured, false);
    assert.equal(res.provider, "typesafe-jev");
  } finally {
    delete process.env.TYPESAFE_DISABLE_DISK_RELOAD;
    if (prevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = prevKey;
  }
});

test("ProductAiService invokes TypeSafeClient.systemOne with image header and returns type-safe colors + hex + category", async () => {
  const prevKey = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "ts_live_unit_test_valid_secret_key_12345";

  let capturedUrl = "";
  let capturedDangerHeader = "";
  let capturedContentType = "";

  const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
    capturedUrl = input;
    const h = new Headers(init?.headers);
    capturedDangerHeader = h.get("typesafe-danger-zone-images") || "";
    capturedContentType = h.get("content-type") || "";

    const probabilities: Record<string, number> = {};
    for (const k of Object.keys(FASHION_COLOR_CATALOG)) {
      probabilities[k] = 0.001;
    }
    probabilities["Bottle Green"] = 0.78;
    probabilities["Mustard"] = 0.15;
    probabilities["Gold"] = 0.04;

    const mockBody = {
      model: "jev-1.13.0",
      answers: {
        primaryColor: {
          type: "choice",
          choice: "Bottle Green",
          confidence: 0.94,
          probabilities,
        },
        isMultiColor: {
          type: "noul",
          noul: 0.22,
        },
        suggestedCategory: {
          type: "choice",
          choice: "Formal Wear",
          confidence: 0.89,
          probabilities: { Kurtis: 0.11, "Formal Wear": 0.89 },
        },
      },
      usage: {
        input_tokens: 412,
        output_tokens: 0,
      },
    };

    return new Response(JSON.stringify(mockBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const svc = ProductAiService.createForTest(mockFetch);
    const result = await svc.detectProductAttributes({
      imageBase64: `data:image/jpeg;base64,${MINIMAL_JPEG_BASE64}`,
      title: "Festive Embroidered Velvet Suit",
      candidateCategories: ["Kurtis", "Formal Wear"],
    });

    assert.equal(result.ok, true);
    assert.equal(result.configured, true);
    assert.equal(result.provider, "typesafe-jev");
    assert.equal(result.model, "jev-1.13.0");
    assert.equal(result.primaryColor, "Bottle Green");
    assert.equal(result.primaryHex, "#004225");
    assert.equal(result.confidence, 0.94);
    assert.deepEqual(result.autoSelectedColors, ["Bottle Green"]);
    assert.equal(result.suggestedColors?.[0]?.name, "Mustard");
    assert.equal(result.suggestedColors?.[0]?.hex, "#d19a20");
    assert.equal(result.suggestedCategory, "Formal Wear");
    assert.equal(result.categoryConfidence, 0.89);

    // Verify TypeSafe Jev multipart image transport + danger-zone header
    assert.ok(capturedUrl.includes("api.typesafe.ai"), `Expected api.typesafe.ai URL, got ${capturedUrl}`);
    assert.equal(capturedDangerHeader, "true");
    assert.ok(
      capturedContentType.includes("multipart/form-data"),
      `Expected multipart/form-data body for image asset, got ${capturedContentType}`,
    );
  } finally {
    if (prevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = prevKey;
  }
});

test("ProductAiService rejects non-JPEG/PNG WebP bytes with clear BadRequestException", async () => {
  const prevKey = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "ts_live_unit_test_valid_secret_key_12345";
  try {
    const svc = new ProductAiService();
    const fakeWebpBase64 = Buffer.from("RIFFxxxxWEBPVP8 ", "ascii").toString("base64");
    await assert.rejects(
      () => svc.detectProductAttributes({ imageBase64: fakeWebpBase64 }),
      /JPEG or PNG/i,
    );
  } finally {
    if (prevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = prevKey;
  }
});
