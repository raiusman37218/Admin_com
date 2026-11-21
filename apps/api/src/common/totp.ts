import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateBase32Secret(byteLen = 20): string {
  const bytes = randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function decodeBase32(secret: string): Buffer {
  const clean = String(secret || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Computes a 6-digit RFC 6238 TOTP code (SHA-1, 30s period) for a Unix timestamp in seconds. */
export function computeTotpCode(
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  stepSec = 30,
): string {
  const counter = Math.floor(nowSec / stepSec);
  const key = decodeBase32(secret);
  const msg = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  msg.writeUInt32BE(high, 0);
  msg.writeUInt32BE(low, 4);
  const hmac = createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code within ±1 30-second step (Unix seconds)
 * and returns the matched time-step counter (or null if invalid / replayed).
 */
export function verifyTotpCodeWithStep(
  secret: string,
  code: string,
  nowSec = Math.floor(Date.now() / 1000),
  lastUsedStep?: number | null,
  stepSec = 30,
): number | null {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const baseStep = Math.floor(nowSec / stepSec);
  for (const delta of [-1, 0, 1]) {
    const candidateStep = baseStep + delta;
    if (typeof lastUsedStep === "number" && candidateStep <= lastUsedStep) {
      continue;
    }
    const expected = computeTotpCode(secret, candidateStep * stepSec, stepSec);
    const a = Buffer.from(clean);
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return candidateStep;
    }
  }
  return null;
}

export function verifyTotpCode(
  secret: string,
  code: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  return verifyTotpCodeWithStep(secret, code, nowSec) !== null;
}

export function hashRecoveryCode(code: string): string {
  const normalized = String(code || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return createHash("sha256").update(`cos_recovery:${normalized}`).digest("hex");
}

export function generateRecoveryCodes(count = 8): { plain: string[]; hashes: string[] } {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = randomBytes(5).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    plain.push(formatted);
    hashes.push(hashRecoveryCode(formatted));
  }
  return { plain, hashes };
}

export function consumeRecoveryCode(
  code: string,
  storedHashes: string[] | null | undefined,
): { matched: boolean; remainingHashes: string[] } {
  const list = Array.isArray(storedHashes) ? storedHashes : [];
  const candidate = hashRecoveryCode(code);
  const candidateBuf = Buffer.from(candidate);
  let matchedIdx = -1;
  for (let i = 0; i < list.length; i += 1) {
    const storedBuf = Buffer.from(String(list[i] || ""));
    if (storedBuf.length === candidateBuf.length && timingSafeEqual(storedBuf, candidateBuf)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx < 0) {
    return { matched: false, remainingHashes: list };
  }
  return {
    matched: true,
    remainingHashes: list.filter((_, idx) => idx !== matchedIdx),
  };
}
