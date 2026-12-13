import bcrypt from "bcryptjs";

export const MAX_PASSWORD_BYTES = 72;

/**
 * Erreur levée pour un mot de passe que bcrypt ne peut pas traiter (plus de 72 octets).
 * Utilisée par : hashPassword (security/password.ts).
 */
export class PasswordError extends Error {
  override readonly name = "PasswordError";
}

/** Utilisée par : register, login (apps/api/src/controllers/auth.ts). */
export async function hashPassword(
  password: string,
  cost: number,
): Promise<string> {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw new PasswordError(
      `Password must be at most ${MAX_PASSWORD_BYTES} bytes`,
    );
  }
  return bcrypt.hash(password, cost);
}

/** Utilisée par : login (apps/api/src/controllers/auth.ts). */
export async function verifyPassword(
  password: string,
  hash: string,
): Promise<boolean> {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) return false;
  return bcrypt.compare(password, hash);
}
