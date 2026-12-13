import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { HttpResponse } from "../types.ts";
import { JSON_CONTENT_TYPE, serializers } from "./serializers.ts";

/**
 * Écrit une réponse sur la connexion, une seule fois (un second envoi est ignoré).
 * Utilisée par : handleRequest (core/kernel.ts).
 */
export async function send(res: ServerResponse, response: HttpResponse): Promise<boolean> {
    if (res.headersSent || res.writableEnded) {
        return false;
    }

    const payload = serializers.serialize(response);
    const headers = { ...response.headers };
    if (headers["content-type"] === undefined && typeof payload === "string" && payload !== "") {
        headers["content-type"] = JSON_CONTENT_TYPE;
    }

    if (payload instanceof Readable) {
        await sendStream(res, response.status, headers, payload);
    } else {
        res.writeHead(response.status, headers);
        res.end(payload);
    }
    return true;
}

/**
 * Envoie un corps en flux au rythme du client, et coupe la connexion si la source échoue.
 * Utilisée par : send (http/send.ts).
 */
async function sendStream(
    res: ServerResponse,
    status: number,
    headers: Record<string, string>,
    source: Readable,
): Promise<void> {
    res.writeHead(status, headers);
    try {
        await pipeline(source, res);
    } catch {
    }
}
