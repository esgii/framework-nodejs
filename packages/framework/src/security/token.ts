import jwt from "jsonwebtoken";

export const ROLES = ["user", "admin"] as const;
export type Role = (typeof ROLES)[number];

export interface TokenPayload {
  readonly sub: number;
  readonly role: Role;
}

/**
 * Erreur levée pour un jeton refusé, avec sa raison (expiré ou invalide).
 * Utilisée par : verifyToken, readPayload (security/token.ts), check (middleware/auth.ts).
 */
export class TokenError extends Error {
  override readonly name = "TokenError";
  readonly reason: "expired" | "invalid";

  constructor(reason: "expired" | "invalid", message: string) {
    super(message);
    this.reason = reason;
  }
}

const ALGORITHM = "HS256";

/** Utilisée par : login (apps/api/src/controllers/auth.ts). */
export function signToken(
  payload: TokenPayload,
  secret: string,
  ttlSeconds: number,
): string {
  return jwt.sign({ sub: String(payload.sub), role: payload.role }, secret, {
    algorithm: ALGORITHM,
    expiresIn: ttlSeconds,
  });
}

/**
 * Vérifie la signature, l'expiration et le contenu d'un jeton, ou lève une TokenError.
 * Utilisée par : check (middleware/auth.ts).
 */
export function verifyToken(token: string, secret: string): TokenPayload {
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new TokenError("expired", "Token expired");
    }
    throw new TokenError("invalid", "Invalid token");
  }
  return readPayload(decoded);
}

/**
 * Vérifie la forme du contenu d'un jeton (sub et role) avant de s'en servir.
 * Utilisée par : verifyToken (security/token.ts).
 */
function readPayload(decoded: unknown): TokenPayload {
  if (typeof decoded !== "object" || decoded === null) {
    throw new TokenError("invalid", "Invalid token payload");
  }
  const sub: unknown = Reflect.get(decoded, "sub");
  const role: unknown = Reflect.get(decoded, "role");
  if (typeof sub !== "string" || !/^[1-9][0-9]*$/.test(sub)) {
    throw new TokenError("invalid", "Invalid token subject");
  }
  if (!isRole(role)) {
    throw new TokenError("invalid", "Invalid token role");
  }
  return { sub: Number(sub), role };
}

/** Utilisée par : readPayload (security/token.ts). */
function isRole(value: unknown): value is Role {
  return ROLES.some((role) => role === value);
}
