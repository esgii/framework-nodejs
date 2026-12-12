import { ForbiddenError, UnauthorizedError } from "../http/errors.ts";
import type { Role } from "../security/token.ts";
import type { Middleware } from "../types.ts";

/**
 * Crée le middleware qui ne laisse passer que les rôles donnés (401 sans utilisateur, 403 avec un autre rôle).
 * Utilisée par : registerRoutes (apps/api/src/routes.ts).
 */
export function requireRole(role: Role, ...others: Role[]): Middleware {
  const allowed: readonly string[] = [role, ...others];

  return async (ctx, next) => {
    if (ctx.user === null) {
      throw new UnauthorizedError("Authentication required");
    }
    if (!allowed.includes(ctx.user.role)) {
      throw new ForbiddenError("Insufficient role");
    }
    return next();
  };
}
