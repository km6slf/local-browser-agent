import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { StatePaths } from './paths.js';

/*
 * File permissions: on POSIX every state file is created with mode 0600 (and the directory 0700) and chmod'ed again
 * in case it already existed. On Windows, chmod only toggles the read-only bit; the state directory lives under
 * %LOCALAPPDATA%, whose default ACL already restricts it to the user (plus SYSTEM and Administrators), which we
 * accept for v1.
 */
const POSIX = process.platform !== 'win32';

export function ensureStateDir(paths: StatePaths): void {
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  if (POSIX) {
    try {
      chmodSync(paths.dir, 0o700);
    } catch {
      /* not ours to change; ignore */
    }
  }
}

/** Write a file readable by the current user only, atomically (temp file + rename). */
export function writePrivateFile(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  if (POSIX) chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{32,}$/;
/** Chrome / Edge extension IDs: 32 letters a-p. */
export const EXTENSION_ID_RE = /^[a-p]{32}$/;

export const PairingSchema = z.object({
  token: z.string().regex(TOKEN_RE),
  extensionId: z.string().min(1).optional(),
  browser: z.enum(['chrome', 'edge']).optional(),
  pairedAt: z.string().optional(),
});
export type Pairing = z.infer<typeof PairingSchema>;

export function readPairing(paths: StatePaths): Pairing | null {
  if (!existsSync(paths.pairing)) return null;
  try {
    const parsed = PairingSchema.safeParse(JSON.parse(readFileSync(paths.pairing, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writePairing(paths: StatePaths, pairing: Pairing): void {
  ensureStateDir(paths);
  writePrivateFile(paths.pairing, JSON.stringify(pairing, null, 2) + '\n');
}

export function readClientToken(paths: StatePaths): string | null {
  try {
    const t = readFileSync(paths.clientToken, 'utf8').trim();
    return t.length > 0 ? t : null;
  } catch {
    return null;
  }
}

/** Read the client token, creating it (32 random bytes, base64url) if missing. */
export function ensureClientToken(paths: StatePaths): string {
  const existing = readClientToken(paths);
  if (existing) return existing;
  ensureStateDir(paths);
  const token = randomBytes(32).toString('base64url');
  writePrivateFile(paths.clientToken, token + '\n');
  return token;
}

/** Constant-time comparison that does not leak the length (both sides hashed first). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
