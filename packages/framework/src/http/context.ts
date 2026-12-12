import type { IncomingMessage } from "node:http";
import { noDatabase } from "../db/connection.ts";
import { toHandle, type DbHandle } from "../db/handle.ts";
import type { Context, ResolvedRoute } from "../types.ts";

const noDb = toHandle(noDatabase);

/**
 * Renvoie l'IP du client, lue dans X-Forwarded-For derrière un proxy de confiance.
 * On garde la dernière adresse de l'en-tête : c'est celle ajoutée par Apache, les autres viennent du client.
 * Utilisée par : buildContext (http/context.ts).
 */
function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
    if (trustProxy) {
        const header = req.headers["x-forwarded-for"];
        const value = Array.isArray(header) ? header.join(",") : header;
        const last = value?.split(",").at(-1)?.trim();
        if (last) {
            return last;
        }
    }
    return req.socket.remoteAddress ?? "";
}

export interface RequestTarget {
    readonly path: string;
    readonly query: URLSearchParams;
}

/**
 * Découpe l'URL de la requête en chemin et en query string.
 * Utilisée par : respond, handleUpgrade (core/kernel.ts), buildContext (http/context.ts).
 */
export function parseTarget(url: string | undefined): RequestTarget {
    const safe = url?.startsWith("/") ? url : "/";
    const parsed = new URL(`http://localhost${safe}`);
    return { path: parsed.pathname, query: parsed.searchParams };
}

/**
 * Construit le contexte (ctx) passé aux middlewares et aux contrôleurs à partir de la requête.
 * Utilisée par : respond, handleUpgrade (core/kernel.ts).
 */
export function buildContext(
    req: IncomingMessage,
    route: ResolvedRoute | null = null,
    params: Record<string, string> = {},
    trustProxy = false,
    body: unknown = undefined,
    db: DbHandle = noDb,
): Context {
    return {
        req,
        params,
        query: parseTarget(req.url).query,
        headers: req.headers,
        body,
        ip: getClientIp(req, trustProxy),
        version: route?.version ?? "",
        user: null,
        route,
        state: new Map(),
        db,
    };
}
