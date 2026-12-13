import type { IncomingMessage } from "node:http";
import { readRaw } from "./body.ts";
import { BadRequestError, UnsupportedMediaTypeError } from "./errors.ts";

export interface UploadedFile {
  readonly field: string;
  readonly filename: string;
  readonly contentType: string;
  readonly data: Buffer;
}

export interface MultipartBody {
  readonly fields: Record<string, string>;
  readonly files: UploadedFile[];
}

const CRLF = Buffer.from("\r\n");
const HEADER_END = Buffer.from("\r\n\r\n");
const DASHES = Buffer.from("--");

/**
 * Lit les paramètres d'un en-tête (form-data; name="photo") dans une Map.
 * Utilisée par : getBoundary, parseMultipart (http/multipart.ts).
 */
function parseParams(header: string): Map<string, string> {
  const params = new Map<string, string>();
  header.replace(
    /;\s*([^=\s;]+)\s*=\s*(?:"([^"]*)"|([^;\s]*))/g,
    (match: string, name: string, quoted: string | undefined, plain: string) => {
      params.set(name.toLowerCase(), quoted ?? plain);
      return match;
    },
  );
  return params;
}

/**
 * Renvoie la partie d'un en-tête avant le premier « ; », en minuscules.
 * Utilisée par : getBoundary, parseMultipart, readMultipart (http/multipart.ts).
 */
function mainValue(header: string): string {
  const semicolon = header.indexOf(";");
  const value = semicolon === -1 ? header : header.slice(0, semicolon);
  return value.trim().toLowerCase();
}

/**
 * Lit la frontière multipart dans l'en-tête Content-Type, ou null.
 * Utilisée par : readMultipart (http/multipart.ts).
 */
export function getBoundary(contentType: string | undefined): string | null {
  if (contentType === undefined || mainValue(contentType) !== "multipart/form-data") {
    return null;
  }
  const boundary = parseParams(contentType).get("boundary");
  return boundary === undefined || boundary === "" ? null : boundary;
}

/**
 * Lit les en-têtes d'une partie multipart dans une Map (noms en minuscules).
 * Utilisée par : parseMultipart (http/multipart.ts).
 */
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
 * Découpe un corps multipart en champs texte et en fichiers, ou 400 s'il est mal formé.
 * Utilisée par : readMultipart (http/multipart.ts).
 */
export function parseMultipart(body: Buffer, boundary: string): MultipartBody {
  const delimiter = Buffer.from(`--${boundary}`);
  const nextDelimiter = Buffer.from(`\r\n--${boundary}`);
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];

  let pos = body.indexOf(delimiter);
  if (pos === -1) {
    throw new BadRequestError("Multipart boundary not found");
  }

  for (;;) {
    pos += delimiter.length;

    if (body.subarray(pos, pos + 2).equals(DASHES)) {
      return { fields, files };
    }
    if (!body.subarray(pos, pos + 2).equals(CRLF)) {
      throw new BadRequestError("Malformed multipart boundary");
    }
    pos += CRLF.length;

    const headerEnd = body.indexOf(HEADER_END, pos);
    if (headerEnd === -1) {
      throw new BadRequestError("Malformed multipart part");
    }
    const headers = parseHeaders(body.subarray(pos, headerEnd).toString("utf8"));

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
        data: Buffer.from(content),
      });
    }

    pos = contentEnd + CRLF.length;
  }
}

/**
 * Lit et découpe une requête multipart/form-data (415, 400 ou 413 en cas de problème).
 * Utilisée par : createJourney (apps/api/src/controllers/journeys.ts), createStep (apps/api/src/controllers/steps.ts), uploadAvatar (apps/api/src/controllers/users.ts).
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
