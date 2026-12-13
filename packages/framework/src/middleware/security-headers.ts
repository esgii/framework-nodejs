import type { ErrorResponder } from "../core/pipeline.js";
import type { HttpResponse, Middleware } from "../types.js";

/**
 * Crée le middleware qui ajoute les en-têtes de sécurité de la config à toutes les réponses, erreurs comprises.
 * Utilisée par : createKernel (core/kernel.ts).
 */
export const securityHeaders =
    (headers: Readonly<Record<string, string>>, onError: ErrorResponder): Middleware =>
        async (_ctx, next) => {
            let response: HttpResponse;
            try {
                response = await next();
            } catch (error: unknown) {
                response = await onError(error);
            }

            const added: Record<string, string> = {};
            for (const [name, value] of Object.entries(headers)) {
                added[name.toLowerCase()] = value;
            }

            return { ...response, headers: { ...added, ...response.headers } };
        };
