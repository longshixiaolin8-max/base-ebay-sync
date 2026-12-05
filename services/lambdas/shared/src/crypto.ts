import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

let cachedKey: Buffer | undefined;

/** The master key for at-rest encryption of OAuth tokens (see encrypt/decrypt below) --
 *  a 32-byte key, base64-encoded, held only as an env var (Vercel: a project environment
 *  variable, never committed). Generate one with `openssl rand -base64 32`. */
function masterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.ENCRYPTION_MASTER_KEY;
  if (!raw) throw new Error("Missing ENCRYPTION_MASTER_KEY environment variable");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(`ENCRYPTION_MASTER_KEY must decode to exactly 32 bytes for AES-256, got ${key.length}`);
  }
  cachedKey = key;
  return key;
}

/**
 * Encrypts plaintext at rest with AES-256-GCM, replacing Secrets Manager now that
 * per-tenant OAuth tokens live directly in the oauth_connections table. Output is
 * `iv.authTag.ciphertext`, each segment base64-encoded, so it's a plain string safe to
 * store in a text column.
 */
export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, masterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext].map((buf) => buf.toString("base64")).join(".");
}

/** Reverses encrypt(). Throws (rather than returning garbage) on a tampered or
 *  wrong-key ciphertext -- GCM's auth tag check fails closed. */
export function decrypt(encrypted: string): string {
  const [ivB64, authTagB64, ciphertextB64] = encrypted.split(".");
  if (!ivB64 || !authTagB64 || !ciphertextB64) {
    throw new Error("Malformed encrypted value (expected iv.authTag.ciphertext)");
  }
  const decipher = createDecipheriv(ALGORITHM, masterKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(authTagB64, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertextB64, "base64")), decipher.final()]);
  return plaintext.toString("utf8");
}
