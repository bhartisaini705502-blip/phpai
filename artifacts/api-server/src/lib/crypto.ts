import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const TAG_LEN = 16;
const PREFIX = "enc:v1:";

let cachedKey: Buffer | null = null;
function getKey(): Buffer {
  if (cachedKey) return cachedKey;
  const seed =
    process.env.APP_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    "dev-fallback-only-change-me-in-production-please";
  cachedKey = Buffer.from(
    hkdfSync("sha256", Buffer.from(seed), Buffer.alloc(0), Buffer.from("php-ai-dev/db-config/v1"), 32),
  );
  return cachedKey;
}

export function encryptSecret(plain: string): string {
  if (!plain) return "";
  if (plain.startsWith(PREFIX)) return plain; // already encrypted
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, getKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString("base64");
}

export function decryptSecret(blob: string): string {
  if (!blob) return "";
  if (!blob.startsWith(PREFIX)) return blob; // legacy plaintext, accept as-is
  try {
    const buf = Buffer.from(blob.slice(PREFIX.length), "base64");
    const iv = buf.subarray(0, IV_LEN);
    const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
    const ct = buf.subarray(IV_LEN + TAG_LEN);
    const decipher = createDecipheriv(ALGO, getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

export function isEncrypted(s: string | undefined | null): boolean {
  return typeof s === "string" && s.startsWith(PREFIX);
}
