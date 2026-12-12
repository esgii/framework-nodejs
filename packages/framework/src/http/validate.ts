import type { Context, HttpResponse, RouteController, RouteSchemas } from "../types.ts";
import { runController } from "./controller.ts";
import { UnprocessableError } from "./errors.ts";

/**
 * Valide le corps avec le schéma de la route (422 sinon), puis appelle le contrôleur avec le corps nettoyé.
 * Utilisée par : respond (core/kernel.ts).
 */
export function validateAndRun(
  schemas: RouteSchemas,
  controller: RouteController,
): (ctx: Context) => Promise<HttpResponse> {
  return async (ctx) => {
    if (schemas.body === undefined) {
      return runController(controller, ctx);
    }
    const result = schemas.body.parse(ctx.body);
    if (!result.ok) {
      throw new UnprocessableError(result.errors);
    }
    return runController(controller, { ...ctx, body: result.value });
  };
}
