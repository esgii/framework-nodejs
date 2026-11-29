import type { IncomingMessage } from "node:http";
import { readRaw } from "./body.ts";
import { BadRequestError, UnsupportedMediaTypeError } from "./errors.ts";

/**
 * Lecture du format multipart/form-data, sans bibliothèque externe (FIL-01, § 2.8).
 *
 * C'est le format qu'utilise un navigateur pour envoyer un formulaire avec un fichier.
 * Le corps est une suite de « parties » séparées par une frontière (boundary) choisie
 * par le client et annoncée dans l'en-tête Content-Type. Chaque fin de ligne est \r\n.
 *
 *   --BOUNDARY
 *   Content-Disposition: form-data; name="title"          ← en-têtes de la partie
 *                                                          ← ligne vide
 *   Rome                                                   ← contenu
 *   --BOUNDARY
 *   Content-Disposition: form-data; name="photo"; filename="colisee.png"
 *   Content-Type: image/png
 *
 *   <octets du fichier>
 *   --BOUNDARY--                                           ← « -- » final : fin du corps
 *
 * Une partie avec `filename` est un fichier ; sans, c'est un champ texte.
 */

/** Un fichier reçu, encore en mémoire. FIL-02 le vérifie et l'écrit sur le disque. */
export interface UploadedFile {
  /** Le nom du champ du formulaire (name="photo"). */
  readonly field: string;
  /** Le nom donné par le client. Information seulement : jamais réutilisé pour écrire (FIL-02). */
  readonly filename: string;
  /** Le type annoncé par le client, application/octet-stream s'il n'en donne pas. */
  readonly contentType: string;
  /** Le contenu exact, octet par octet. */
  readonly data: Buffer;
}

/** Le résultat de la lecture : les champs texte d'un côté, les fichiers de l'autre. */
export interface MultipartBody {
  readonly fields: Record<string, string>;
  readonly files: UploadedFile[];
}

const CRLF = Buffer.from("\r\n");
const HEADER_END = Buffer.from("\r\n\r\n");
const DASHES = Buffer.from("--");

/**
 * Lit les paramètres d'un en-tête : `form-data; name="photo"; filename="a.png"`
 * donne { name: "photo", filename: "a.png" }. Valeurs entre guillemets ou non.
 * Noms en minuscules.
 */
function parseParams(header: string): Map<string, string> {
  const params = new Map<string, string>();
  // replace sert ici seulement à parcourir les correspondances (comme dans url.ts) :
  // ses paramètres sont typés, sans `!` ni `as`. Une valeur entre guillemets arrive
  // dans `quoted`, sinon dans `plain` (quoted vaut alors undefined).
  header.replace(
    /;\s*([^=\s;]+)\s*=\s*(?:"([^"]*)"|([^;\s]*))/g,
    (match: string, name: string, quoted: string | undefined, plain: string) => {
      params.set(name.toLowerCase(), quoted ?? plain);
      return match;
    },
  );
  return params;
}

/** La partie avant le premier « ; » d'un en-tête, en minuscules : "multipart/form-data". */
function mainValue(header: string): string {
  const semicolon = header.indexOf(";");
  const value = semicolon === -1 ? header : header.slice(0, semicolon);
  return value.trim().toLowerCase();
}

/**
 * Lit la frontière dans l'en-tête Content-Type.
 * Renvoie null si ce n'est pas du multipart/form-data ou si la frontière manque.
 */
export function getBoundary(contentType: string | undefined): string | null {
  if (contentType === undefined || mainValue(contentType) !== "multipart/form-data") {
    return null;
  }
  const boundary = parseParams(contentType).get("boundary");
  return boundary === undefined || boundary === "" ? null : boundary;
}

/** Lit les lignes d'en-têtes d'une partie : noms en minuscules. */
function parseHeaders(text: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of text.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      throw new BadRequestError("Malformed multipart header");
    }
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return headers;
}

/**
 * Découpe un corps multipart déjà lu en mémoire.
 * Travaille sur des octets (Buffer) et pas sur du texte : un fichier image contient
 * des octets qui ne sont pas du texte valide, et les convertir les abîmerait.
 *
 * Corps mal formé → 400.
 */
export function parseMultipart(body: Buffer, boundary: string): MultipartBody {
  const delimiter = Buffer.from(`--${boundary}`);
  // Entre deux parties, la frontière est précédée du \r\n qui termine le contenu.
  const nextDelimiter = Buffer.from(`\r\n--${boundary}`);
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];

  // Tout ce qui précède la première frontière (le « préambule ») est ignoré.
  let pos = body.indexOf(delimiter);
  if (pos === -1) {
    throw new BadRequestError("Multipart boundary not found");
  }

  for (;;) {
    pos += delimiter.length;

    // « --BOUNDARY-- » : c'est la dernière frontière, le corps est fini.
    if (body.subarray(pos, pos + 2).equals(DASHES)) {
      return { fields, files };
    }
    // Sinon la frontière doit être suivie d'une fin de ligne.
    if (!body.subarray(pos, pos + 2).equals(CRLF)) {
      throw new BadRequestError("Malformed multipart boundary");
    }
    pos += CRLF.length;

    // Les en-têtes de la partie s'arrêtent à la première ligne vide.
    const headerEnd = body.indexOf(HEADER_END, pos);
    if (headerEnd === -1) {
      throw new BadRequestError("Malformed multipart part");
    }
    const headers = parseHeaders(body.subarray(pos, headerEnd).toString("utf8"));

    // Le contenu va jusqu'à la frontière suivante.
    const contentStart = headerEnd + HEADER_END.length;
    const contentEnd = body.indexOf(nextDelimiter, contentStart);
    if (contentEnd === -1) {
      throw new BadRequestError("Multipart body ended before the closing boundary");
    }
    const content = body.subarray(contentStart, contentEnd);

    const disposition = headers.get("content-disposition");
    if (disposition === undefined || mainValue(disposition) !== "form-data") {
      throw new BadRequestError("Multipart part without form-data disposition");
    }
    const params = parseParams(disposition);
    const field = params.get("name");
    if (field === undefined) {
      throw new BadRequestError("Multipart part without a name");
    }

    const filename = params.get("filename");
    if (filename === undefined) {
      fields[field] = content.toString("utf8");
    } else {
      files.push({
        field,
        filename,
        contentType: headers.get("content-type") ?? "application/octet-stream",
        // Copie : le fichier ne garde pas tout le corps en mémoire avec lui.
        data: Buffer.from(content),
      });
    }

    // On se place sur la frontière suivante (après son \r\n de tête).
    pos = contentEnd + CRLF.length;
  }
}

/**
 * Lit une requête multipart/form-data et la découpe (FIL-01).
 *
 * - Autre type que multipart/form-data → 415.
 * - Frontière absente → 400.
 * - Corps plus gros que maxBytes → 413 (lecture morceau par morceau, readRaw).
 * - Corps mal formé → 400.
 *
 * À appeler dans le contrôleur d'une route d'envoi de fichier : readBody laisse
 * le flux intact quand le corps n'est pas du JSON.
 */
export async function readMultipart(req: IncomingMessage, maxBytes: number): Promise<MultipartBody> {
  const contentType = req.headers["content-type"];
  if (contentType === undefined || mainValue(contentType) !== "multipart/form-data") {
    throw new UnsupportedMediaTypeError("Expected multipart/form-data");
  }
  const boundary = getBoundary(contentType);
  if (boundary === null) {
    throw new BadRequestError("Missing multipart boundary");
  }
  return parseMultipart(await readRaw(req, maxBytes), boundary);
}
