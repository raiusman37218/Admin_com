import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Injectable } from "@nestjs/common";
import { getEnv } from "../config/env";

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT 100.64.0.0/10
  /^0\./,
  /^\[?::\]?$/,
  /^\[?::1\]?$/,
  /^\[?::ffff:/i,
  /^\[?fc/i,
  /^\[?fd/i,
  /^\[?fe[89ab]/i,
];

function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean.startsWith("::ffff:")) {
    const tail = clean.slice(7);
    // IPv4 dotted or hex mapped form
    if (tail.includes(".")) return isPrivateIpAddress(tail);
    const parts = tail.split(":");
    if (parts.length === 2) {
      const hi = parseInt(parts[0], 16);
      const lo = parseInt(parts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpAddress(ipv4);
      }
    }
    return true;
  }
  return PRIVATE_IP_PATTERNS.some((rx) => rx.test(clean));
}

function scryptAsync(password: string, salt: string, keylen = 64): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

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

  /** Non-blocking password hashing for request paths. */
  async hashPasswordAsync(password: string): Promise<string> {
    const salt = randomBytes(16).toString("base64url");
    const derived = (await scryptAsync(String(password), salt, 64)).toString("base64url");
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

  /** Non-blocking constant-time password verification for request paths. */
  async verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
    const [scheme, salt, hash] = String(storedHash || "").split(":");
    if (scheme !== "scrypt" || !salt || !hash) return false;
    const actual = Buffer.from((await scryptAsync(String(password), salt, 64)).toString("base64url"));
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
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv, { authTagLength: 16 });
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
    const authTag = Buffer.from(tagB64, "base64url");
    if (authTag.length !== 16) {
      throw new Error("Invalid credential authentication tag length.");
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.masterKey,
      Buffer.from(ivB64, "base64url"),
      { authTagLength: 16 },
    );
    decipher.setAuthTag(authTag);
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

  /** Synchronous SSRF guard for tenant-configured outbound webhook URLs. */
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
    if (parsed.username || parsed.password) {
      throw new Error("Credentials in webhook URLs are forbidden.");
    }
    const host = parsed.hostname.toLowerCase();
    const unbracketed = host.replace(/^\[|\]$/g, "");
    if (!unbracketed || (!isIP(unbracketed) && !unbracketed.includes("."))) {
      throw new Error("Single-label internal hostnames are forbidden (SSRF protection).");
    }
    if (isPrivateIpAddress(host)) {
      throw new Error("Private or loopback webhook hosts are forbidden (SSRF protection).");
    }
    return parsed;
  }

  /** DNS-resolving SSRF guard — verifies all resolved IPv4/IPv6 addresses are public. */
  async assertSafeExternalUrlAsync(rawUrl: string): Promise<URL> {
    const parsed = this.assertSafeExternalUrl(rawUrl);
    const unbracketed = parsed.hostname.replace(/^\[|\]$/g, "");
    if (isIP(unbracketed)) {
      if (isPrivateIpAddress(unbracketed)) {
        throw new Error("Private or loopback webhook IP is forbidden (SSRF protection).");
      }
      return parsed;
    }
    const records = await lookup(unbracketed, { all: true, verbatim: true }).catch(() => []);
    if (!records.length) {
      throw new Error("Webhook hostname could not be resolved.");
    }
    for (const rec of records) {
      if (isPrivateIpAddress(rec.address)) {
        throw new Error("Webhook hostname resolves to a private or loopback IP (SSRF protection).");
      }
    }
    return parsed;
  }
}
