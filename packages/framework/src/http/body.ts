import type { IncomingMessage } from "node:http";
import { BadRequestError, PayloadTooLargeError } from "./errors.js";

/**
 * Vrai si l'en-tête Content-Type annonce du JSON.
 * Utilisée par : readBody (http/body.ts).
 */
function isJson(contentType: string | undefined): boolean {
    const type = contentType?.split(";")[0]?.trim().toLowerCase();
    return type === "application/json";
}

/**
 * Lit tout le corps d'une requête en octets bruts, ou 413 au-delà de la taille maximale.
 * Utilisée par : readBody (http/body.ts), readMultipart (http/multipart.ts).
 */
export function readRaw(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;

        req.on("data", (chunk: Buffer) => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > maxBytes) {
                tooLarge = true;
                chunks.length = 0;
                reject(new PayloadTooLargeError(`Body larger than ${maxBytes} bytes`));
                return;
            }
            chunks.push(chunk);
        });

        req.on("end", () => resolve(Buffer.concat(chunks)));

        req.on("error", reject);
    });
}

/**
 * Lit et parse le corps JSON d'une requête (400 si invalide), ou undefined si ce n'est pas du JSON.
 * Utilisée par : respond (core/kernel.ts).
 */
export async function readBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
    if (!isJson(req.headers["content-type"])) {
        return undefined;
    }

    const text = (await readRaw(req, maxBytes)).toString("utf8");
    if (text === "") {
        return undefined;
    }
    try {
        const value: unknown = JSON.parse(text);
        return value;
    } catch {
        throw new BadRequestError("Invalid JSON body");
    }
}
