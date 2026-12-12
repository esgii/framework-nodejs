import type { CorsConfig } from "../core/config.js";
import type { ErrorResponder } from "../core/pipeline.js";
import { ForbiddenError } from "../http/errors.js";
import type { HttpResponse, Middleware } from "../types.js";

const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization";

/**
 * Crée le middleware CORS : 403 pour une origine non autorisée, 204 sur la pré-vérification, en-tête Allow-Origin sur les réponses.
 * Utilisée par : createKernel (core/kernel.ts).
 */
export const cors =
    (config: CorsConfig, onError: ErrorResponder): Middleware =>
        async (ctx, next) => {
            const origin = ctx.headers["origin"];
            if (!config.enabled || origin === undefined) {
                return next();
            }

            if (!config.origins.includes(origin)) {
                throw new ForbiddenError(`Origin not allowed: ${origin}`);
            }

            if (ctx.req.method === "OPTIONS") {
                return {
                    status: 204,
                    headers: {
                        "access-control-allow-origin": origin,
                        "access-control-allow-methods": ALLOWED_METHODS,
                        "access-control-allow-headers": ALLOWED_HEADERS,
                    },
                    body: null,
                };
            }

            let response: HttpResponse;
            try {
                response = await next();
            } catch (error: unknown) {
                response = await onError(error);
            }
            return { ...response, headers: { ...response.headers, "access-control-allow-origin": origin } };
        };
