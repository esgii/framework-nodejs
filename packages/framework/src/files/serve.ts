import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { UploadsConfig } from "../core/config.ts";
import { NotFoundError } from "../http/errors.ts";
import { stream } from "../http/response.ts";
import type { Controller, HttpResponse } from "../types.ts";
import { contentTypeFor } from "./storage.ts";

/**
 * Envoie en flux un fichier du dossier d'uploads, ou 404 s'il est absent ou hors du dossier.
 * Utilisée par : serveUploads (files/serve.ts), showAvatar (apps/api/src/controllers/users.ts).
 */
export async function serveFile(requested: string, uploads: UploadsConfig): Promise<HttpResponse> {
  const dir = path.resolve(uploads.dir);
  const full = path.resolve(dir, requested);

  if (!full.startsWith(dir + path.sep)) {
    throw new NotFoundError();
  }

  const info = await stat(full).catch(() => null);
  if (info === null || !info.isFile()) {
    throw new NotFoundError();
  }

  const response = stream(createReadStream(full), contentTypeFor(full));
  response.headers["content-length"] = String(info.size);
  return response;
}

/**
 * Crée le contrôleur qui sert le fichier demandé dans le paramètre {path*} de la route.
 * Utilisée par : la route GET /files/{path*} de registerRoutes (apps/api/src/routes.ts).
 */
export function serveUploads(uploads: UploadsConfig): Controller<{ path: string }> {
  return ({ params }) => serveFile(params.path, uploads);
}
