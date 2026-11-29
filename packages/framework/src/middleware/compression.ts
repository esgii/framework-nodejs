import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { Readable } from "node:stream";
import type { Middleware } from "../types.ts";
import { JSON_CONTENT_TYPE, serializers } from "../http/serializers.ts";

// version "promesse" de gzip, pour pouvoir écrire await
const gzipAsync = promisify(gzip);

/** Vrai si l'en-tête Accept-Encoding autorise gzip. */
export function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined) {
    return false;
  }
  for (const part of header.split(",")) {
    // "gzip;q=0.5" -> name = "gzip", params = ["q=0.5"]
    const [name, ...params] = part
      .split(";")
      .map((piece) => piece.trim().toLowerCase());
    if (name !== "gzip") {
      continue;
    }
    // pas de q : accepté ; q=0 : refusé explicitement
    const q = params.find((param) => param.startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  }
  return false;
}

/** Ajoute Accept-Encoding à l'en-tête Vary, en gardant ce qui y est déjà. */
function addVary(headers: Record<string, string>): void {
  const current = headers["vary"];
  headers["vary"] =
    current === undefined ? "Accept-Encoding" : `${current}, Accept-Encoding`;
}

export function compression(threshold = 1024): Middleware {
  return async (ctx, next) => {
    // la compression agit sur la réponse finale : d'abord la suite de la chaîne
    const response = await next();
    // copie des en-têtes : on ne modifie pas l'objet du contrôleur
    const headers = { ...response.headers };
    addVary(headers);
    // déjà compressé, ou client qui ne sait pas lire gzip
    if (
      headers["content-encoding"] !== undefined ||
      !acceptsGzip(ctx.req.headers["accept-encoding"])
    ) {
      return { ...response, headers };
    }
    // même transformation que send() : objet -> texte JSON, etc.
    const payload = serializers.serialize(response);
    // flux : taille inconnue ; petit corps : la compression ne vaut pas le coup
    if (payload instanceof Readable || Buffer.byteLength(payload) < threshold) {
      return { ...response, headers };
    }
    // le corps devient un Buffer : send() ne devinera plus que c'est du JSON
    if (headers["content-type"] === undefined) {
      headers["content-type"] = JSON_CONTENT_TYPE;
    }
    headers["content-encoding"] = "gzip";
    // l'ancienne longueur est fausse une fois compressé
    delete headers["content-length"];
    return { ...response, headers, body: await gzipAsync(payload) };
  };
}
