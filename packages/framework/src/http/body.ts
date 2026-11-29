import type { IncomingMessage } from "node:http";
import { BadRequestError, PayloadTooLargeError } from "./errors.js";

/** Vrai si l'en-tête Content-Type annonce du JSON ("application/json; charset=utf-8" compris). */
function isJson(contentType: string | undefined): boolean {
    const type = contentType?.split(";")[0]?.trim().toLowerCase();
    return type === "application/json";
}

/**
 * Lit tout le corps d'une requête en octets bruts, avec une taille maximale (§ 2.9).
 * Partagé par le JSON (readBody) et les fichiers (readMultipart, FIL-01).
 *
 * - Le corps est lu morceau par morceau en comptant sa taille : au-delà de maxBytes → 413.
 * - Les octets sont rendus tels quels (Buffer) : c'est à l'appelant de les interpréter.
 */
export function readRaw(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;

        req.on("data", (chunk: Buffer) => {
            // Trop gros : on ignore la suite sans la garder en mémoire.
            // Le reste est quand même lu jusqu'au bout, pour que le client reçoive bien la 413.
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

        // Si la promesse est déjà rejetée en 413, cet appel ne change plus rien.
        req.on("end", () => resolve(Buffer.concat(chunks)));

        // Connexion coupée pendant la lecture.
        req.on("error", reject);
    });
}

/**
 * Lit et analyse le corps d'une requête JSON (§ 2.5), avec une taille maximale (§ 2.9).
 *
 * - Au-delà de maxBytes → 413 (readRaw).
 * - JSON invalide → 400.
 * - Corps vide → undefined.
 * - Autre type que JSON → undefined, sans rien lire : le flux reste intact
 *   pour le téléversement de fichiers, qui le lira lui-même (readMultipart).
 *
 * Le résultat est unknown : on ne sait pas ce que le client a envoyé avant
 * de l'avoir validé (la validation vient ensuite).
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
        // Annoté unknown : JSON.parse renvoie any, qu'on ne laisse pas sortir.
        const value: unknown = JSON.parse(text);
        return value;
    } catch {
        throw new BadRequestError("Invalid JSON body");
    }
}
