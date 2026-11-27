import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BadRequestException, Injectable } from "@nestjs/common";
import {
  APIError,
  AuthenticationError,
  BadRequestError,
  Image,
  TypeSafeClient,
  TypeSafeError,
  choice,
  noul,
  type ChoiceCriteria,
  type Fetch,
  type Question,
} from "@typesafe-ai/sdk";
import { isPlaceholderSecret } from "@commerce-os/shared";

/**
 * Curated fashion & catalog color palette synchronized 1:1 with
 * `apps/web/data/variantOptions.js` (`fashionColors`).
 * Choice supports 2..255 alternatives; 92 colors fit comfortably in a single `choice()` question.
 */
export const FASHION_COLOR_CATALOG = {
  // Neutrals & Monochromes
  Black: { hex: "#171717", hint: "Solid black shade" },
  "Jet Black": { hex: "#0a0a0a", hint: "Deepest pitch jet black" },
  White: { hex: "#ffffff", hint: "Pure crisp optical white" },
  "Off White": { hex: "#f7f4ed", hint: "Soft warm off-white" },
  Ivory: { hex: "#fffff0", hint: "Creamy ivory white" },
  Cream: { hex: "#fffdd0", hint: "Light buttery cream" },
  Beige: { hex: "#d8c3a5", hint: "Neutral pale sandy beige" },
  Fawn: { hex: "#c8b39b", hint: "Light warm tan-beige fawn" },
  Biscuit: { hex: "#e3d2be", hint: "Warm pale biscuit neutral" },
  Champagne: { hex: "#f7e7ce", hint: "Soft shimmering champagne beige" },
  Sand: { hex: "#c2a477", hint: "Warm desert sand tone" },
  Camel: { hex: "#b98c5b", hint: "Classic golden camel tan" },
  Grey: { hex: "#808080", hint: "Medium neutral grey" },
  "Ash Grey": { hex: "#b2beb5", hint: "Cool pale ash grey" },
  Charcoal: { hex: "#36454f", hint: "Dark slate charcoal grey" },
  "Smoke Grey": { hex: "#708090", hint: "Muted steel smoke grey" },
  Silver: { hex: "#c0c0c0", hint: "Metallic or light silver grey" },
  Zinc: { hex: "#7b8794", hint: "Cool metallic bluish-grey zinc" },

  // Festive & Eastern Favorites
  Red: { hex: "#dc2626", hint: "True bright red" },
  Green: { hex: "#16a34a", hint: "True medium vibrant green" },
  Maroon: { hex: "#800000", hint: "Rich dark brownish-red maroon" },
  "Deep Maroon": { hex: "#5b0e14", hint: "Very dark oxblood deep maroon" },
  "Bottle Green": { hex: "#004225", hint: "Deep dark bottle green" },
  "Forest Green": { hex: "#173d29", hint: "Dark muted pine forest green" },
  "Emerald Green": { hex: "#046307", hint: "Rich jewel emerald green" },
  Rust: { hex: "#b7410e", hint: "Reddish-brown rust tone" },
  Mustard: { hex: "#d19a20", hint: "Warm earthy mustard yellow" },
  Ochre: { hex: "#cc7722", hint: "Golden brownish-yellow ochre" },
  Plum: { hex: "#673147", hint: "Deep reddish-purple plum" },
  Wine: { hex: "#722f37", hint: "Dark red wine shade" },
  Burgundy: { hex: "#681b2b", hint: "Deep purplish-red burgundy" },
  "Ruby Red": { hex: "#9b111e", hint: "Jewel-toned ruby red" },
  Crimson: { hex: "#dc143c", hint: "Strong bright crimson red" },
  "Deep Red": { hex: "#b30000", hint: "Saturated dark red" },
  Magenta: { hex: "#c2185b", hint: "Purplish-red vibrant magenta" },
  "Hot Pink": { hex: "#ff2d87", hint: "Bright vivid hot pink" },
  "Shocking Pink": { hex: "#fc0fc0", hint: "Intense neon/festive shocking pink" },
  Gold: { hex: "#d4af37", hint: "Metallic or warm gold" },
  "Antique Gold": { hex: "#b59410", hint: "Aged muted brassy antique gold" },
  "Dull Gold": { hex: "#c5a059", hint: "Soft matte dull gold" },
  Copper: { hex: "#b87333", hint: "Reddish metallic copper" },
  Bronze: { hex: "#cd7f32", hint: "Warm metallic brown bronze" },

  // Summer Pastels
  Pink: { hex: "#f472b6", hint: "Medium classic pink" },
  Yellow: { hex: "#eab308", hint: "Bright sunny yellow" },
  "Powder Blue": { hex: "#b0e0e6", hint: "Soft pale dusty powder blue" },
  "Sky Blue": { hex: "#87ceeb", hint: "Clear light sky blue" },
  "Ice Blue": { hex: "#d0f0fd", hint: "Very pale frosty ice blue" },
  "Baby Pink": { hex: "#f4c2c2", hint: "Soft pastel baby pink" },
  "Blush Pink": { hex: "#de9ca7", hint: "Muted warm blush pink" },
  "Dusty Rose": { hex: "#dcae96", hint: "Muted earthy pinkish dusty rose" },
  Peach: { hex: "#ffcba4", hint: "Soft warm pastel peach" },
  Coral: { hex: "#ff7f50", hint: "Pinkish-orange vibrant coral" },
  Salmon: { hex: "#fa8072", hint: "Warm pink-orange salmon" },
  "Mint Green": { hex: "#98ff98", hint: "Fresh pale pastel mint green" },
  Pistachio: { hex: "#93c572", hint: "Soft nutty yellow-green pistachio" },
  "Sage Green": { hex: "#9caf88", hint: "Muted greyish-green sage" },
  "Sea Green": { hex: "#2e8b57", hint: "Medium ocean sea green" },
  Lilac: { hex: "#c8a2c8", hint: "Pale pinkish-purple lilac" },
  Lavender: { hex: "#b69ad4", hint: "Soft floral pastel lavender" },
  Mauve: { hex: "#e0b0ff", hint: "Pale muted purple mauve" },
  "Pastel Yellow": { hex: "#fff9a6", hint: "Soft butter pastel yellow" },
  Lemon: { hex: "#fff44f", hint: "Crisp bright lemon yellow" },
  Vanilla: { hex: "#f3e5ab", hint: "Warm custard vanilla cream" },

  // Jewel & Royal Shades
  Blue: { hex: "#2563eb", hint: "True medium blue" },
  Purple: { hex: "#9333ea", hint: "True medium vibrant purple" },
  "Royal Blue": { hex: "#2546a8", hint: "Deep saturated royal blue" },
  "Navy Blue": { hex: "#172a53", hint: "Very dark classic navy blue" },
  "Midnight Blue": { hex: "#191970", hint: "Inky dark midnight blue" },
  Sapphire: { hex: "#0f52ba", hint: "Bright jewel sapphire blue" },
  Teal: { hex: "#187b7b", hint: "Dark blue-green teal" },
  Turquoise: { hex: "#40e0d0", hint: "Bright tropical cyan-green turquoise" },
  "Peacock Blue": { hex: "#005f73", hint: "Deep rich teal-blue peacock" },
  Indigo: { hex: "#4b0082", hint: "Deep blue-violet indigo" },
  "Deep Purple": { hex: "#3b1e54", hint: "Dark regal deep purple" },
  Amethyst: { hex: "#9966cc", hint: "Medium-light jewel amethyst purple" },
  Violet: { hex: "#8a2be2", hint: "Vivid bluish-purple violet" },

  // Earthy & Warm
  Orange: { hex: "#ea580c", hint: "True bright orange" },
  "Olive Green": { hex: "#556b2f", hint: "Earthy military olive green" },
  Khaki: { hex: "#c3b091", hint: "Light earthy greenish-tan khaki" },
  Terracotta: { hex: "#e2725b", hint: "Baked clay brownish-orange terracotta" },
  "Brick Red": { hex: "#cb4154", hint: "Earthy warm brick red" },
  "Rust Orange": { hex: "#c04000", hint: "Burnt deep rust orange" },
  Amber: { hex: "#ffbf00", hint: "Warm honey golden amber" },
  Brown: { hex: "#704a32", hint: "Medium classic brown" },
  Chocolate: { hex: "#4e2a1e", hint: "Rich dark cocoa chocolate brown" },
  Mocha: { hex: "#967969", hint: "Soft milky coffee mocha brown" },
  Coffee: { hex: "#6f4e37", hint: "Roasted medium-dark coffee brown" },
  Tan: { hex: "#d2b48c", hint: "Light warm leather tan" },
  "Multi Colour": {
    hex: "linear-gradient(135deg,#db4c77,#f2cf32,#237542,#3267a8)",
    hint: "Equal mix of 3+ bright distinct colors with no single dominant shade",
  },
} as const;

export type FashionColorName = keyof typeof FASHION_COLOR_CATALOG;

const FASHION_COLOR_CRITERIA: { readonly [K in FashionColorName]: string } = Object.fromEntries(
  Object.entries(FASHION_COLOR_CATALOG).map(([name, meta]) => [name, meta.hint]),
) as { readonly [K in FashionColorName]: string };

export interface DetectProductAiInput {
  imageBase64?: string;
  imageUrl?: string;
  title?: string;
  description?: string;
  candidateCategories?: string[];
}

export interface DetectedColorEntry {
  name: FashionColorName;
  hex: string;
  probability: number;
}

export interface DetectProductAiResult {
  ok: boolean;
  configured: boolean;
  provider: "typesafe-jev";
  model: string;
  message?: string;
  primaryColor?: FashionColorName;
  primaryHex?: string;
  confidence?: number;
  autoSelectedColors?: FashionColorName[];
  secondaryColors?: DetectedColorEntry[];
  suggestedColors?: DetectedColorEntry[];
  colorHexMap?: Record<string, string>;
  isMultiColor?: boolean;
  multiColorProbability?: number;
  suggestedCategory?: string | null;
  categoryConfidence?: number | null;
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
  };
}

export interface TypeSafeRuntimeConfig {
  apiKey: string;
  baseURL: string;
  defaultModel: string;
}

function readEnvKeyFromDisk(targetKeys: string[]): Record<string, string> {
  const found: Record<string, string> = {};
  const candidates = [
    path.resolve(process.cwd(), ".env.local"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env.local"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(__dirname, "../../../../../.env.local"),
    path.resolve(__dirname, "../../../../../.env"),
  ];
  const seen = new Set<string>();
  for (const filePath of candidates) {
    if (seen.has(filePath) || !existsSync(filePath)) continue;
    seen.add(filePath);
    try {
      const content = readFileSync(filePath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const k = line.slice(0, eq).trim();
        if (!targetKeys.includes(k) || found[k]) continue;
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (val) found[k] = val;
      }
    } catch {
      // Ignore unreadable env file
    }
  }
  return found;
}

export function resolveTypeSafeConfig(): TypeSafeRuntimeConfig {
  let apiKey = String(process.env.TYPESAFE_API_KEY || "").trim();
  let baseURL = String(process.env.TYPESAFE_BASE_URL || "").trim();
  let defaultModel = String(process.env.TYPESAFE_DEFAULT_MODEL || "").trim();

  // Hot-reload from .env / .env.local if user pasted TYPESAFE_API_KEY after server start
  if ((!apiKey || isPlaceholderSecret(apiKey)) && process.env.TYPESAFE_DISABLE_DISK_RELOAD !== "1") {
    const disk = readEnvKeyFromDisk(["TYPESAFE_API_KEY", "TYPESAFE_BASE_URL", "TYPESAFE_DEFAULT_MODEL"]);
    if (disk.TYPESAFE_API_KEY && !isPlaceholderSecret(disk.TYPESAFE_API_KEY)) {
      apiKey = disk.TYPESAFE_API_KEY;
      process.env.TYPESAFE_API_KEY = apiKey;
    }
    if (!baseURL && disk.TYPESAFE_BASE_URL) baseURL = disk.TYPESAFE_BASE_URL;
    if (!defaultModel && disk.TYPESAFE_DEFAULT_MODEL) defaultModel = disk.TYPESAFE_DEFAULT_MODEL;
  }

  if (isPlaceholderSecret(apiKey)) {
    apiKey = "";
  }

  return {
    apiKey,
    baseURL,
    defaultModel: defaultModel || "jev-latest",
  };
}

function isPngOrJpegBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  // PNG: 89 50 4E 47
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  // JPEG: FF D8 FF
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return isPng || isJpeg;
}

function stripBase64DataUrl(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  if (trimmed.startsWith("data:") && commaIdx > 0) {
    return trimmed.slice(commaIdx + 1).trim();
  }
  return trimmed;
}

function isBlockedInternalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".internal") ||
    lower.endsWith(".local")
  ) {
    return process.env.NODE_ENV === "production";
  }
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lower)) {
    return process.env.NODE_ENV === "production";
  }
  return false;
}

@Injectable()
export class ProductAiService {
  private customFetch?: Fetch;

  static createForTest(customFetch: Fetch): ProductAiService {
    const svc = new ProductAiService();
    svc.customFetch = customFetch;
    return svc;
  }

  getStatus() {
    const cfg = resolveTypeSafeConfig();
    return {
      configured: Boolean(cfg.apiKey),
      provider: "typesafe-jev" as const,
      model: cfg.defaultModel,
    };
  }

  private async resolveImageAsset(input: DetectProductAiInput): Promise<Image | null> {
    if (input.imageBase64) {
      const cleanBase64 = stripBase64DataUrl(input.imageBase64);
      const buf = Buffer.from(cleanBase64, "base64");
      if (!buf.length) {
        throw new BadRequestException("Provided imageBase64 decoded to empty bytes.");
      }
      if (buf.length > 15 * 1024 * 1024) {
        throw new BadRequestException("Image exceeds 15MB limit for AI color analysis.");
      }
      if (!isPngOrJpegBytes(buf)) {
        throw new BadRequestException(
          "TypeSafe Jev requires JPEG or PNG image bytes. Convert WebP/AVIF to JPEG before sending.",
        );
      }
      return Image.fromBase64(cleanBase64);
    }

    if (input.imageUrl) {
      let parsed: URL;
      try {
        parsed = new URL(input.imageUrl);
      } catch {
        throw new BadRequestException("Invalid imageUrl provided.");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new BadRequestException("imageUrl must use http:// or https://.");
      }
      if (isBlockedInternalHost(parsed.hostname)) {
        throw new BadRequestException("Internal or private network image URLs are not allowed.");
      }

      const fetchFn = this.customFetch || globalThis.fetch;
      const res = await fetchFn(parsed.toString(), { method: "GET" });
      if (!res.ok) {
        throw new BadRequestException(`Unable to fetch imageUrl (HTTP ${res.status}).`);
      }
      const arr = new Uint8Array(await res.arrayBuffer());
      if (!arr.length || !isPngOrJpegBytes(arr)) {
        throw new BadRequestException(
          "Remote image URL must point to a valid JPEG or PNG file for Jev vision analysis.",
        );
      }
      return new Image(arr);
    }

    return null;
  }

  async detectProductAttributes(input: DetectProductAiInput): Promise<DetectProductAiResult> {
    const cfg = resolveTypeSafeConfig();
    if (!cfg.apiKey) {
      return {
        ok: false,
        configured: false,
        provider: "typesafe-jev",
        model: cfg.defaultModel,
        message: "Add TYPESAFE_API_KEY to your .env file to activate TypeSafe Jev visual color detection.",
      };
    }

    const title = String(input.title || "").trim().slice(0, 300);
    const description = String(input.description || "").trim().slice(0, 1500);
    const photo = await this.resolveImageAsset(input);

    if (!photo && !title && !description) {
      throw new BadRequestException("Provide at least a product photo, title, or description for AI detection.");
    }

    const client = new TypeSafeClient({
      apiKey: cfg.apiKey,
      ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
      defaultModel: cfg.defaultModel,
      defaultHeaders: {
        "TypeSafe-Danger-Zone-Images": "true",
      },
      timeout: 18000,
      ...(this.customFetch ? { fetch: this.customFetch } : {}),
    });

    // Deduplicate valid workspace category options (2..60) for optional category suggestion
    const cleanCategories = Array.from(
      new Set(
        (input.candidateCategories || [])
          .map((c) => String(c || "").trim())
          .filter((c) => c.length > 0 && c.length <= 80),
      ),
    ).slice(0, 60);

    const statePayload: Record<string, string | Image> = {};
    if (photo) statePayload.productPhoto = photo;
    if (title) statePayload.productTitle = title;
    if (description) statePayload.productDescription = description;

    try {
      const baseQuestions = {
        primaryColor: choice(
          "Ignore studio backdrop, props, hangers, and model skin or hair. Select the single shade that most accurately describes the main product or garment.",
          FASHION_COLOR_CRITERIA,
        ),
        isMultiColor: noul(
          "Does the product itself feature multiple distinct prominent colors, color-blocking, or heavy contrasting multi-shade print?",
        ),
      };

      const dynamicQuestions: Record<string, Question> = { ...baseQuestions };
      if (cleanCategories.length >= 2) {
        const categoryCriteria: ChoiceCriteria = Object.fromEntries(cleanCategories.map((c) => [c, null]));
        dynamicQuestions.suggestedCategory = choice(
          "Which catalog category best matches this product?",
          categoryCriteria,
        );
      }

      const result = await client.systemOne({
        state: statePayload,
        questions: dynamicQuestions,
      });

      const colorAns = result.answers.primaryColor as {
        readonly type: "choice";
        readonly choice: FashionColorName;
        readonly confidence: number;
        readonly probabilities: Readonly<Record<FashionColorName, number>>;
      };
      const multiAns = result.answers.isMultiColor as {
        readonly type: "noul";
        readonly noul: number;
      };
      const catAns = result.answers.suggestedCategory as
        | {
            readonly type: "choice";
            readonly choice: string;
            readonly confidence: number;
          }
        | undefined;

      const primaryColor: FashionColorName =
        colorAns.choice in FASHION_COLOR_CATALOG ? colorAns.choice : "Black";
      const primaryHex = FASHION_COLOR_CATALOG[primaryColor].hex;
      const confidence = Number(colorAns.confidence ?? 0);

      // Extract secondary candidate colors from Jev's calibrated probability distribution
      const sortedSecondary: DetectedColorEntry[] = (
        Object.entries(colorAns.probabilities || {}) as Array<[FashionColorName, number]>
      )
        .filter(([name, prob]) => name !== primaryColor && name in FASHION_COLOR_CATALOG && Number(prob) >= 0.1)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .slice(0, 4)
        .map(([name, prob]) => ({
          name,
          hex: FASHION_COLOR_CATALOG[name].hex,
          probability: Number(Number(prob).toFixed(4)),
        }));

      const multiProb = Number(multiAns?.noul ?? 0);
      const isMultiColor = multiProb >= 0.72;

      const autoSelectedColors: FashionColorName[] = [primaryColor];
      for (const sec of sortedSecondary) {
        if (sec.probability >= 0.24 && autoSelectedColors.length < 3) {
          autoSelectedColors.push(sec.name);
        }
      }
      if (isMultiColor && multiProb >= 0.82 && !autoSelectedColors.includes("Multi Colour")) {
        // Keep primary shade selected and surface Multi Colour as a suggestion unless primary itself is Multi Colour
      }

      const suggestedColors: DetectedColorEntry[] = sortedSecondary.filter(
        (s) => !autoSelectedColors.includes(s.name),
      );
      if (
        isMultiColor &&
        primaryColor !== "Multi Colour" &&
        !autoSelectedColors.includes("Multi Colour") &&
        !suggestedColors.some((s) => s.name === "Multi Colour")
      ) {
        suggestedColors.unshift({
          name: "Multi Colour",
          hex: FASHION_COLOR_CATALOG["Multi Colour"].hex,
          probability: Number(multiProb.toFixed(4)),
        });
      }

      const colorHexMap: Record<string, string> = {};
      for (const c of autoSelectedColors) {
        colorHexMap[c] = FASHION_COLOR_CATALOG[c].hex;
      }
      for (const s of suggestedColors) {
        colorHexMap[s.name] = s.hex;
      }

      return {
        ok: true,
        configured: true,
        provider: "typesafe-jev",
        model: result.model || cfg.defaultModel,
        primaryColor,
        primaryHex,
        confidence: Number(confidence.toFixed(4)),
        autoSelectedColors,
        secondaryColors: sortedSecondary,
        suggestedColors,
        colorHexMap,
        isMultiColor,
        multiColorProbability: Number(multiProb.toFixed(4)),
        suggestedCategory: catAns ? catAns.choice : null,
        categoryConfidence: catAns ? Number(Number(catAns.confidence ?? 0).toFixed(4)) : null,
        usage: {
          inputTokens: result.usage?.input_tokens ?? null,
          outputTokens: result.usage?.output_tokens ?? null,
        },
      };
    } catch (err: unknown) {
      if (err instanceof AuthenticationError) {
        throw new BadRequestException(
          "TypeSafe API authentication failed. Please verify TYPESAFE_API_KEY in your .env file.",
        );
      }
      if (err instanceof BadRequestError) {
        throw new BadRequestException(`TypeSafe Jev rejected the request: ${err.message}`);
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
}
