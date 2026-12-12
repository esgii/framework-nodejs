import { Readable } from "node:stream";
import type { HttpResponse } from "../types.ts";

export type SerializerFn = (body: unknown) => string | Buffer;

export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/**
 * Garde seulement le type de contenu ("application/json; charset=utf-8" → "application/json").
 * Utilisée par : register, serialize (http/serializers.ts).
 */
function mediaType(value: string): string {
    const index = value.indexOf(";");
    return (index === -1 ? value : value.slice(0, index)).trim().toLowerCase();
}

/**
 * Crée le registre des sérialiseurs par type de contenu (JSON, texte et HTML inscrits d'office).
 * Utilisée par : la constante serializers (http/serializers.ts).
 */
export function createSerializerRegistry() {
    const serializers = new Map<string, SerializerFn>();

/** Utilisée par : registerDefaults (http/serializers.ts), et l'app via registerSerializer. */
    function register(contentType: string, fn: SerializerFn): void {
        serializers.set(mediaType(contentType), fn);
    }

/**
 * Transforme le corps d'une réponse en texte, en Buffer ou en flux, selon son Content-Type.
 * Utilisée par : send (http/send.ts), compression (middleware/compression.ts).
 */
    function serialize(response: HttpResponse): string | Buffer | Readable {
        const { body } = response;
        if (body === null || body === undefined) {
            return "";
        }
        if (body instanceof Readable || Buffer.isBuffer(body)) {
            return body;
        }
        const type = mediaType(response.headers["content-type"] ?? JSON_CONTENT_TYPE);
        const fn = serializers.get(type);
        if (fn === undefined) {
            throw new Error(`No serializer registered for "${type}"`);
        }
        return fn(body);
    }

/**
 * Inscrit les sérialiseurs JSON, texte brut et HTML.
 * Utilisée par : createSerializerRegistry, reset (http/serializers.ts).
 */
    function registerDefaults(): void {
        register("application/json", (body) => JSON.stringify(body));
        register("text/plain", (body) => String(body));
        register("text/html", (body) => String(body));
    }

/**
 * Retire les formats ajoutés et remet ceux d'office.
 * Utilisée par : test/setup.ts, avant chaque test.
 */
    function reset(): void {
        serializers.clear();
        registerDefaults();
    }

    registerDefaults();

    return { register, serialize, reset };
}

export const serializers = createSerializerRegistry();
export const registerSerializer = serializers.register;
