import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { UploadsConfig } from "../core/config.ts";
import { PayloadTooLargeError, UnsupportedMediaTypeError } from "../http/errors.ts";
import type { UploadedFile } from "../http/multipart.ts";

/**
 * Extension donnée au fichier enregistré, selon son type.
 * Un type autorisé par la config mais absent de cette table reçoit ".bin".
 */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

/**
 * Le chemin inverse, pour renvoyer un fichier (FIL-03) : "a.png" → "image/png".
 * Extension inconnue → application/octet-stream (« des octets, sans plus de précision »).
 */
export function contentTypeFor(name: string): string {
  const extension = path.extname(name).toLowerCase();
  const found = Object.entries(EXTENSIONS).find(([, ext]) => ext === extension);
  return found === undefined ? "application/octet-stream" : found[0];
}

/** Ce qu'on sait d'un fichier une fois rangé. `name` sert à le retrouver (FIL-03). */
export interface StoredFile {
  /** Nom généré par le serveur : "3f2b...-....png". Jamais celui du client. */
  readonly name: string;
  /** Type normalisé : "image/png". */
  readonly contentType: string;
  /** Taille en octets. */
  readonly size: number;
}

/** "Image/PNG; foo=bar" → "image/png". */
function normalizeType(contentType: string): string {
  const semicolon = contentType.indexOf(";");
  const value = semicolon === -1 ? contentType : contentType.slice(0, semicolon);
  return value.trim().toLowerCase();
}

/**
 * Range un fichier reçu (readMultipart, FIL-01) dans le répertoire de stockage (FIL-02, § 2.8).
 *
 * Dans l'ordre :
 * 1. type absent de config.uploads.allowedTypes → 415 ;
 * 2. plus gros que config.uploads.maxBytes → 413 ;
 * 3. nom généré par le serveur : un UUID aléatoire + l'extension du type ;
 * 4. écriture dans config.uploads.dir (créé au besoin).
 *
 * Les deux vérifications ont lieu AVANT d'écrire : un fichier refusé ne touche
 * jamais le disque, il n'y a donc rien à supprimer.
 *
 * Le nom envoyé par le client (`file.filename`) n'est jamais utilisé : un nom comme
 * "../../etc/passwd" permettrait sinon d'écrire en dehors du dossier.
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
  // "wx" : échoue si le fichier existe déjà, au lieu de l'écraser en silence.
  await writeFile(path.join(uploads.dir, name), file.data, { flag: "wx" });

  return { name, contentType, size: file.data.length };
}
