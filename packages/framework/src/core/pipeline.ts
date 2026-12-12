import type { HttpResponse, Middleware, RouteDefinition } from "../types.js";

/**
 * Construit la chaîne de middlewares d'une requête : les globaux, puis ceux des groupes et de la route.
 * Utilisée par : respond, handleUpgrade (core/kernel.ts).
 */
export function buildChain<M = Middleware>(
  globals: readonly M[],
  route?: { readonly middlewares: readonly M[] },
): M[] {
  return [...globals, ...(route?.middlewares ?? [])];
}

export type ErrorResponder = (
  error: unknown,
) => HttpResponse | Promise<HttpResponse>;

/**
 * Renvoie une 500 minimale, pour le cas où le gestionnaire d'erreurs plante lui-même.
 * Utilisée par : withErrorHandling (core/pipeline.ts).
 */
function fallbackResponse(): HttpResponse {
  return {
    status: 500,
    headers: {},
    body: {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal Server Error",
        details: null,
      },
    },
  };
}

/**
 * Enveloppe une chaîne de middlewares pour que toute erreur devienne une réponse HTTP, au lieu de faire planter la requête.
 * Utilisée par : respond, handleUpgrade (core/kernel.ts).
 */
export function withErrorHandling<C>(
  run: (ctx: C) => Promise<HttpResponse>,
  onError: ErrorResponder,
): (ctx: C) => Promise<HttpResponse> {
  return async (ctx) => {
    try {
      return await run(ctx);
    } catch (error: unknown) {
      try {
        return await onError(error);
      } catch {
        return fallbackResponse();
      }
    }
  };
}
