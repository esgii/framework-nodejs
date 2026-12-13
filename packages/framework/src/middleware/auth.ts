import { UnauthorizedError } from "../http/errors.ts";
import {
  TokenError,
  verifyToken,
  type TokenPayload,
} from "../security/token.ts";
import type { Context, Middleware } from "../types.ts";

const BEARER = /^Bearer \S+$/i;
const PREFIX_LENGTH = "Bearer ".length;

export interface AuthOptions {
  readonly optional?: boolean;
  readonly queryParam?: string;
}

/**
 * Crée le middleware qui lit le jeton Bearer, le vérifie et remplit ctx.user (401 sinon, sauf en mode optionnel).
 * Utilisée par : registerRoutes (apps/api/src/routes.ts).
 */
export function authenticate(
  secret: string,
  options: AuthOptions = {},
): Middleware {
  return async (ctx, next) => {
    const header =
      ctx.req.headers.authorization ?? fromQuery(ctx, options.queryParam);

    if (header === undefined) {
      if (options.optional === true) return next();
      throw new UnauthorizedError("Authentication required");
    }
    if (!BEARER.test(header)) {
      throw new UnauthorizedError("Invalid authorization header");
    }

    const payload = check(header.slice(PREFIX_LENGTH), secret);
    ctx.user = { id: String(payload.sub), role: payload.role };
    return next();
  };
}
/**
 * Lit le jeton dans un paramètre de query (?token=…) et le présente comme un en-tête Bearer.
 * Utilisée par : authenticate (middleware/auth.ts).
 */
function fromQuery(ctx: Context, name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const token = ctx.query.get(name);
  return token === null ? undefined : `Bearer ${token}`;
}

/**
 * Vérifie le jeton et transforme ses erreurs en 401 (expiré ou invalide).
 * Utilisée par : authenticate (middleware/auth.ts).
 */
function check(token: string, secret: string): TokenPayload {
  try {
    return verifyToken(token, secret);
  } catch (error) {
    if (error instanceof TokenError && error.reason === "expired") {
      throw new UnauthorizedError("Token expired");
    }
    throw new UnauthorizedError("Invalid token");
  }
}
