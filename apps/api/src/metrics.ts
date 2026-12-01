import { Readable } from "node:stream";
import { HttpError, json, type Controller, type HttpResponse, type Middleware } from "@carnet/framework";

/**
 * APP-44 : les compteurs de la route de métriques (§ 3.4 : « les temps de réponse sont mesurables »,
 * et la démonstration doit montrer l'effet de la compression et de la limitation de débit).
 *
 * Tout est gardé en mémoire, dans le processus : un redémarrage remet les compteurs à zéro.
 * C'est suffisant pour une démonstration ; un vrai service enverrait ces chiffres à un outil dédié.
 *
 * Deux middlewares, placés de part et d'autre de la limitation de débit et de la compression :
 *
 *   record → rateLimit → compression → measure → (route) → contrôleur
 *
 * - `record`, le plus à l'extérieur, voit TOUT : la durée, le statut final (y compris un 429
 *   levé par la limitation de débit) et la taille réellement envoyée, après compression ;
 * - `measure`, juste après la compression, voit la réponse AVANT qu'elle soit compressée.
 * La différence entre les deux tailles, c'est ce que la compression a économisé.
 */
export interface Metrics {
    /** À brancher avant la limitation de débit et la compression. */
    readonly record: Middleware;
    /** À brancher après la compression. */
    readonly measure: Middleware;
    /** Le contrôleur de GET /metrics. */
    readonly show: Controller;
}

/** La taille du corps en octets, telle qu'il partira (ou 0 pour un flux, dont on ne connaît pas la taille). */
function bodyBytes(response: HttpResponse): number {
    const { body } = response;
    if (body === null || body === undefined || body instanceof Readable) return 0;
    if (Buffer.isBuffer(body)) return body.length;
    if (typeof body === "string") return Buffer.byteLength(body);
    // Un objet part en JSON (le format par défaut du framework).
    return Buffer.byteLength(JSON.stringify(body));
}

/** Un nombre arrondi à deux décimales, plus lisible dans la réponse. */
function round(value: number): number {
    return Math.round(value * 100) / 100;
}

/** `now` est remplaçable pour les tests (durées et uptime prévisibles). */
export function createMetrics(now: () => number = Date.now): Metrics {
    const startedAt = now();
    let total = 0;
    let totalMs = 0;
    let maxMs = 0;
    const byStatus = new Map<number, number>();
    let gzipped = 0;
    let bytesBefore = 0;
    let bytesAfter = 0;

    function count(status: number, ms: number): void {
        total += 1;
        totalMs += ms;
        maxMs = Math.max(maxMs, ms);
        byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
    }

    const record: Middleware = async (_ctx, next) => {
        const start = now();
        let response: HttpResponse;
        try {
            response = await next();
        } catch (error: unknown) {
            // Une erreur (429 de la limitation de débit, 404, 422…) traverse sans réponse :
            // on compte le statut qu'elle va donner, puis on la laisse au gestionnaire d'erreurs.
            count(error instanceof HttpError ? error.status : 500, now() - start);
            throw error;
        }
        count(response.status, now() - start);
        bytesAfter += bodyBytes(response);
        if (response.headers["content-encoding"] === "gzip") gzipped += 1;
        return response;
    };

    const measure: Middleware = async (_ctx, next) => {
        const response = await next();
        bytesBefore += bodyBytes(response);
        return response;
    };

    const show: Controller = () => {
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
                // 0.25 : on n'a envoyé que le quart des octets. 1 : aucune économie.
                ratio: bytesBefore === 0 ? 1 : round(bytesAfter / bytesBefore),
            },
        });
    };

    return { record, measure, show };
}
