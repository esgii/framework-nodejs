import { Readable } from "node:stream";
import { HttpError, json, type HttpResponse, type Next } from "@carnet/framework";

/** Un middleware qui ne lit pas le contexte : il se teste sans fabriquer de faux contexte. */
type ContextFreeMiddleware = (ctx: unknown, next: Next) => Promise<HttpResponse>;

export interface Metrics {
    readonly record: ContextFreeMiddleware;
    readonly measure: ContextFreeMiddleware;
    readonly show: () => HttpResponse;
}

/**
 * Mesure la taille en octets du corps d'une réponse (0 pour un flux).
 * Utilisée par : record, measure (metrics.ts).
 */
function bodyBytes(response: HttpResponse): number {
    const { body } = response;
    if (body === null || body === undefined || body instanceof Readable) return 0;
    if (Buffer.isBuffer(body)) return body.length;
    if (typeof body === "string") return Buffer.byteLength(body);
    return Buffer.byteLength(JSON.stringify(body));
}

/**
 * Arrondit un nombre à deux décimales.
 * Utilisée par : show (metrics.ts).
 */
function round(value: number): number {
    return Math.round(value * 100) / 100;
}

/**
 * Crée les compteurs de requêtes : les middlewares record et measure, et le contrôleur show.
 * Utilisée par : createApp (app.ts), et les tests (apps/test/metrics.test.ts).
 */
export function createMetrics(now: () => number = Date.now): Metrics {
    const startedAt = now();
    let total = 0;
    let totalMs = 0;
    let maxMs = 0;
    const byStatus = new Map<number, number>();
    let gzipped = 0;
    let bytesBefore = 0;
    let bytesAfter = 0;

    /**
     * Ajoute une requête aux compteurs : total, durée et statut.
     * Utilisée par : record (metrics.ts).
     */
    function count(status: number, ms: number): void {
        total += 1;
        totalMs += ms;
        maxMs = Math.max(maxMs, ms);
        byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
    }

    /**
     * Middleware qui compte chaque requête (y compris les 429) et la taille envoyée après compression.
     * Utilisée par : createApp (app.ts), avant la limitation de débit.
     */
    const record: ContextFreeMiddleware = async (_ctx, next) => {
        const start = now();
        let response: HttpResponse;
        try {
            response = await next();
        } catch (error: unknown) {
            count(error instanceof HttpError ? error.status : 500, now() - start);
            throw error;
        }
        count(response.status, now() - start);
        bytesAfter += bodyBytes(response);
        if (response.headers["content-encoding"] === "gzip") gzipped += 1;
        return response;
    };

    /**
     * Middleware qui mesure la taille des réponses avant compression.
     * Utilisée par : createApp (app.ts), après la compression.
     */
    const measure: ContextFreeMiddleware = async (_ctx, next) => {
        const response = await next();
        bytesBefore += bodyBytes(response);
        return response;
    };

    /**
     * Renvoie les compteurs en JSON : requêtes par statut, temps de réponse, effet de la compression.
     * Utilisée par : la route GET /metrics (routes.ts).
     */
    const show = (): HttpResponse => {
        const statuses = Object.fromEntries([...byStatus].sort(([a], [b]) => a - b).map(([s, n]) => [String(s), n]));
        return json({
            uptimeSeconds: Math.floor((now() - startedAt) / 1000),
            requests: {
                total,
                byStatus: statuses,
                rateLimited: byStatus.get(429) ?? 0,
            },
            responseTimeMs: {
                average: total === 0 ? 0 : round(totalMs / total),
                max: maxMs,
            },
            compression: {
                gzippedResponses: gzipped,
                bytesBeforeCompression: bytesBefore,
                bytesSent: bytesAfter,
                bytesSaved: bytesBefore - bytesAfter,
                ratio: bytesBefore === 0 ? 1 : round(bytesAfter / bytesBefore),
            },
        });
    };

    return { record, measure, show };
}
