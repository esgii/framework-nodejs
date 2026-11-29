import type { Context, HttpResponse, RouteController, RouteSchemas } from "../types.ts";
import { runController } from "./controller.ts";
import { UnprocessableError } from "./errors.ts";

/**
 * Valide le corps de la requête juste avant le contrôleur (VAL-07, § 2.6 et § 3.4).
 *
 *   const run = compose(chain, validateAndRun(route.schemas, route.controller));
 *
 * - Pas de schéma sur la route : le contrôleur reçoit le corps tel quel.
 * - Corps invalide : UnprocessableError (422), avec une erreur par champ.
 *   Le contrôleur n'est pas appelé.
 * - Corps valide : le contrôleur reçoit la valeur nettoyée (clés inconnues retirées,
 *   valeurs par défaut posées), donc jamais un authorId envoyé par le client.
 *
 * Placé au bout de la chaîne, après les middlewares : un client non connecté
 * reçoit 401 (auth) avant qu'on regarde son corps.
 *
 * Le contexte d'origine n'est pas modifié : le contrôleur reçoit une copie
 * avec le nouveau corps (body est en lecture seule dans Context).
 */
export function validateAndRun(
  schemas: RouteSchemas,
  controller: RouteController,
): (ctx: Context) => Promise<HttpResponse> {
  // async : une 422 devient une promesse rejetée, comme toute autre erreur de la chaîne.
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
