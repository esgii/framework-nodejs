import { HttpError } from "../http/errors.js";
import type { Context, HttpResponse, Middleware } from "../types.js";

/**
 * Écrit la ligne de journal d'une requête : durée, IP, URL, user-agent, statut, nom de la route.
 * Utilisée par : logger (middleware/logger.ts).
 */
function writeLine(ctx: Context, start: number, status: number): void {
    const url = ctx.req.url ?? "-";
    const userAgent = ctx.headers["user-agent"] ?? "-";
    const routeName = ctx.route?.name ?? "-";
    console.log(`${Date.now() - start}ms ${ctx.ip} ${url} ${userAgent} ${status} ${routeName}`);
}

/**
 * Crée le middleware qui journalise chaque requête sur une ligne, y compris les erreurs.
 * Utilisée par : createKernel (core/kernel.ts).
 */
export const logger = (): Middleware => async (ctx, next) => {
    const start = Date.now();

    let response: HttpResponse;
    try {
        response = await next();
    } catch (error: unknown) {
        writeLine(ctx, start, error instanceof HttpError ? error.status : 500);
        throw error;
    }

    writeLine(ctx, start, response.status);
    return response;
};
