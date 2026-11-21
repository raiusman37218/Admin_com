import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { Injectable } from "@nestjs/common";
import { getEnv } from "../config/env";

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?fc/i,
  /^\[?fd/i,
  /^\[?fe80:/i,
];

@Injectable()
export class CryptoService {
  private readonly masterKey: Buffer;

  constructor() {
    const raw = getEnv().ENCRYPTION_MASTER_KEY;
    this.masterKey =
      /^[0-9a-fA-F]{64}$/.test(raw)
        ? Buffer.from(raw, "hex")
        : createHash("sha256").update(raw).digest();
  }

  /** Password hashing using scrypt (16-byte salt, 64-byte key). */
  hashPassword(password: string): string {
    const salt = randomBytes(16).toString("base64url");
    const derived = scryptSync(String(password), salt, 64).toString("base64url");
    return `scrypt:${salt}:${derived}`;
  }

  /** Constant-time password verification (compatible with migrated legacy hashes). */
  verifyPassword(password: string, storedHash: string): boolean {
    const [scheme, salt, hash] = String(storedHash || "").split(":");
    if (scheme !== "scrypt" || !salt || !hash) return false;
    const actual = Buffer.from(scryptSync(String(password), salt, 64).toString("base64url"));
    const expected = Buffer.from(hash);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  /** Generate cryptographically secure opaque token + its SHA-256 DB lookup hash. */
  generateToken(byteLength = 32): { raw: string; hash: string } {
    const raw = randomBytes(byteLength).toString("base64url");
    return { raw, hash: this.sha256(raw) };
  }

  sha256(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  /** AES-256-GCM authenticated encryption for third-party API credentials at rest. */
  encryptJson(payload: Record<string, unknown>): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `v1:${iv.toString("base64url")}:${authTag.toString("base64url")}:${encrypted.toString("base64url")}`;
  }

  decryptJson<T = Record<string, string>>(ciphertext: string | null | undefined): T {
    if (!ciphertext) return {} as T;
    const parts = ciphertext.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error("Unsupported credential ciphertext format.");
    }
    const [, ivB64, tagB64, dataB64] = parts;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.masterKey,
      Buffer.from(ivB64, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString("utf8")) as T;
  }

  /** Constant-time HMAC-SHA256 verification (supports hex or base64 signatures). */
  verifyHmacSha256(
    rawBody: Buffer | string,
    secret: string,
    signatureHeader: string | undefined,
    encoding: "hex" | "base64" = "hex",
  ): boolean {
    if (!secret || !signatureHeader) return false;
    const cleaned = signatureHeader.replace(/^sha256=/i, "").trim();
    const expected = createHmac("sha256", secret).update(rawBody).digest(encoding);
    const a = Buffer.from(cleaned);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  maskSecret(value?: string | null): string {
    const str = String(value || "").trim();
    if (!str) return "";
    if (str.length <= 6) return "••••••";
    return `${"•".repeat(Math.min(12, str.length - 4))}${str.slice(-4)}`;
  }

  /** SSRF guard for tenant-configured outbound webhook URLs. */
  assertSafeExternalUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("Invalid URL format.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Only http:// and https:// URLs are allowed.");
    }
    if (getEnv().NODE_ENV === "production" && parsed.protocol !== "https:") {
      throw new Error("Production webhooks must use https://.");
    }
    const host = parsed.hostname.toLowerCase();
    if (PRIVATE_IP_PATTERNS.some((rx) => rx.test(host))) {
      throw new Error("Private or loopback webhook hosts are forbidden (SSRF protection).");
    }
    return parsed;
  }
}
