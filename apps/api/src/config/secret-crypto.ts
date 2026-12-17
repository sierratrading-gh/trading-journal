import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * AES-256-GCM authenticated encryption for secrets persisted in PostgreSQL (`app_setting`).
 *
 * Key resolution order:
 *   1. `SETTINGS_ENCRYPTION_KEY` env var (64-char hex or 44-char base64 = 32 bytes).
 *   2. Persistent key file on an app-only volume (`SECRETS_DIR/encryption.key`, mode 0600),
 *      auto-generated once on first boot if absent.
 *
 * Keeping the key outside PostgreSQL means `pg_dump` backups never expose plaintext API keys
 * or broker passwords, while brand-new Docker installs still require zero manual `.env` setup.
 */

export interface EncryptedSecretEnvelope {
  alg: 'aes-256-gcm';
  v: 1;
  iv: string; // base64, 12 bytes
  tag: string; // base64, 16 bytes
  ct: string; // base64
}

export function isEncryptedSecretEnvelope(v: unknown): v is EncryptedSecretEnvelope {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    o.alg === 'aes-256-gcm' &&
    o.v === 1 &&
    typeof o.iv === 'string' &&
    typeof o.tag === 'string' &&
    typeof o.ct === 'string'
  );
}

/** Parse a 32-byte key from hex (64 chars) or base64. Throws if invalid. */
export function parseEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  throw new Error(
    'SETTINGS_ENCRYPTION_KEY must be 32 bytes encoded as 64 hex characters or base64.',
  );
}

/** Generate a fresh 256-bit hex-encoded key. */
export function generateHexKey(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

/**
 * Resolve the 32-byte AES-256-GCM master key from `envValue` or `keyFilePath`.
 * Auto-creates `keyFilePath` (mode 0600) on first boot when neither exists.
 */
export function loadOrCreateEncryptionKey(
  envValue: string | undefined,
  keyFilePath: string,
): Buffer {
  const fromEnv = (envValue ?? '').trim();
  if (fromEnv) {
    return parseEncryptionKey(fromEnv);
  }
  if (existsSync(keyFilePath)) {
    const fileVal = readFileSync(keyFilePath, 'utf8').trim();
    if (fileVal) {
      return parseEncryptionKey(fileVal);
    }
  }
  const hex = generateHexKey(32);
  mkdirSync(dirname(keyFilePath), { recursive: true });
  writeFileSync(keyFilePath, `${hex}\n`, { encoding: 'utf8', mode: 0o600 });
  return Buffer.from(hex, 'hex');
}

/**
 * Resolve `INGEST_API_KEY` from `envValue` (if >= minLength) or an auto-generated
 * key file (mounted read-only into the `providers` container). Mode 0644 allows the
 * non-root `provider` user to read the dedicated `ingest-key` volume.
 */
export function loadOrCreateIngestApiKey(
  envValue: string | undefined,
  keyFilePath: string | null,
  minLength = 16,
): { key: string; source: 'env' | 'generated' | 'none' } {
  const fromEnv = (envValue ?? '').trim();
  if (fromEnv.length >= minLength) {
    // Keep the shared key file in sync when configured (e.g. Docker ingest-key volume)
    // so the providers container always authenticates cleanly even without .env.
    if (keyFilePath) {
      try {
        mkdirSync(dirname(keyFilePath), { recursive: true });
        writeFileSync(keyFilePath, `${fromEnv}\n`, { encoding: 'utf8', mode: 0o644 });
      } catch {
        // Non-fatal: e.g. read-only test environment.
      }
    }
    return { key: fromEnv, source: 'env' };
  }

  if (!keyFilePath) {
    return { key: fromEnv, source: fromEnv ? 'env' : 'none' };
  }

  if (existsSync(keyFilePath)) {
    const existing = readFileSync(keyFilePath, 'utf8').trim();
    if (existing.length >= minLength) {
      return { key: existing, source: 'generated' };
    }
  }

  const generated = generateHexKey(32);
  mkdirSync(dirname(keyFilePath), { recursive: true });
  writeFileSync(keyFilePath, `${generated}\n`, { encoding: 'utf8', mode: 0o644 });
  return { key: generated, source: 'generated' };
}

export function encryptSecret(plaintext: string, key: Buffer): EncryptedSecretEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'aes-256-gcm',
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  };
}

export function decryptSecret(envelope: EncryptedSecretEnvelope, key: Buffer): string {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
