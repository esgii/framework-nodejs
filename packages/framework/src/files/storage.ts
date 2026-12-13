import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { UploadsConfig } from "../core/config.ts";
import { PayloadTooLargeError, UnsupportedMediaTypeError } from "../http/errors.ts";
import type { UploadedFile } from "../http/multipart.ts";

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

/**
 * Devine le type MIME d'un fichier d'après son extension (a.png → image/png).
 * Utilisée par : serveFile (files/serve.ts).
 */
export function contentTypeFor(name: string): string {
  const extension = path.extname(name).toLowerCase();
  const found = Object.entries(EXTENSIONS).find(([, ext]) => ext === extension);
  return found === undefined ? "application/octet-stream" : found[0];
}

export interface StoredFile {
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

/**
 * Réduit un Content-Type à son type en minuscules ("Image/PNG; foo=bar" → "image/png").
 * Utilisée par : saveUpload (files/storage.ts).
 */
function normalizeType(contentType: string): string {
  const semicolon = contentType.indexOf(";");
  const value = semicolon === -1 ? contentType : contentType.slice(0, semicolon);
  return value.trim().toLowerCase();
}

/**
 * Vérifie le type et la taille d'un fichier reçu, puis l'enregistre sous un nom généré par le serveur.
 * Utilisée par : createJourney (apps/api/src/controllers/journeys.ts), createStep (apps/api/src/controllers/steps.ts), uploadAvatar (apps/api/src/controllers/users.ts).
 */
export async function saveUpload(file: UploadedFile, uploads: UploadsConfig): Promise<StoredFile> {
  const contentType = normalizeType(file.contentType);
  if (!uploads.allowedTypes.includes(contentType)) {
    throw new UnsupportedMediaTypeError(`File type not allowed: ${contentType}`);
  }
  if (file.data.length > uploads.maxBytes) {
    throw new PayloadTooLargeError(`File larger than ${uploads.maxBytes} bytes`);
  }

  const name = `${randomUUID()}${EXTENSIONS[contentType] ?? ".bin"}`;
  await mkdir(uploads.dir, { recursive: true });
  await writeFile(path.join(uploads.dir, name), file.data, { flag: "wx" });

  return { name, contentType, size: file.data.length };
}
