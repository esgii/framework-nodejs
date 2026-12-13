import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { Readable } from "node:stream";
import type { Middleware } from "../types.ts";
import { JSON_CONTENT_TYPE, serializers } from "../http/serializers.ts";

const gzipAsync = promisify(gzip);

/**
 * Vrai si l'en-tête Accept-Encoding du client autorise gzip.
 * Utilisée par : compression (middleware/compression.ts).
 */
export function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined) {
    return false;
  }
  for (const part of header.split(",")) {
    const [name, ...params] = part
      .split(";")
      .map((piece) => piece.trim().toLowerCase());
    if (name !== "gzip") {
      continue;
    }
    const q = params.find((param) => param.startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  }
  return false;
}

/**
 * Ajoute Accept-Encoding à l'en-tête Vary, sans écraser sa valeur.
 * Utilisée par : compression (middleware/compression.ts).
 */
function addVary(headers: Record<string, string>): void {
  const current = headers["vary"];
  headers["vary"] =
    current === undefined ? "Accept-Encoding" : `${current}, Accept-Encoding`;
}

/**
 * Crée le middleware qui compresse en gzip les réponses à partir de threshold octets (1 Ko par défaut) quand le client l'accepte.
 * Utilisée par : createApp (apps/api/src/app.ts).
 */
export function compression(threshold = 1024): Middleware {
  return async (ctx, next) => {
    const response = await next();
    const headers = { ...response.headers };
    addVary(headers);
    if (
      headers["content-encoding"] !== undefined ||
      !acceptsGzip(ctx.headers["accept-encoding"])
    ) {
      return { ...response, headers };
    }
    const payload = serializers.serialize(response);
    if (payload instanceof Readable || Buffer.byteLength(payload) < threshold) {
      return { ...response, headers };
    }
    if (headers["content-type"] === undefined) {
      headers["content-type"] = JSON_CONTENT_TYPE;
    }
    headers["content-encoding"] = "gzip";
    delete headers["content-length"];
    return { ...response, headers, body: await gzipAsync(payload) };
  };
}
