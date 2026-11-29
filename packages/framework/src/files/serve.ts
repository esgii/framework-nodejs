import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { UploadsConfig } from "../core/config.ts";
import { NotFoundError } from "../http/errors.ts";
import { stream } from "../http/response.ts";
import type { Controller, HttpResponse } from "../types.ts";
import { contentTypeFor } from "./storage.ts";

/**
 * Renvoie un fichier du répertoire de stockage (FIL-03, § 2.8).
 *
 * 1. Calcule le vrai chemin avec path.resolve : les « .. » sont appliqués,
 *    "sub/../../secret.txt" devient ".../secret.txt".
 * 2. Vérifie que ce chemin est DANS le dossier : il doit commencer par le dossier
 *    suivi d'un séparateur (« / »). Sinon → 404.
 * 3. Vérifie que c'est un vrai fichier (pas un dossier, pas absent). Sinon → 404.
 * 4. Renvoie un flux (CTL-06) : le fichier est lu et envoyé morceau par morceau,
 *    jamais chargé entier en mémoire.
 *
 * Toujours 404, jamais 403, pour un chemin interdit : on ne dit pas à un curieux
 * qu'il a trouvé quelque chose.
 */
export async function serveFile(requested: string, uploads: UploadsConfig): Promise<HttpResponse> {
  const dir = path.resolve(uploads.dir);
  const full = path.resolve(dir, requested);

  // Le séparateur compte : sans lui, ".../uploads2/x.txt" commencerait par ".../uploads".
  if (!full.startsWith(dir + path.sep)) {
    throw new NotFoundError();
  }

  // stat échoue si le fichier est absent ou si le chemin est invalide (octet nul...) :
  // pour le client, c'est simplement « introuvable », comme un dossier.
  const info = await stat(full).catch(() => null);
  if (info === null || !info.isFile()) {
    throw new NotFoundError();
  }

  const response = stream(createReadStream(full), contentTypeFor(full));
  response.headers["content-length"] = String(info.size);
  return response;
}

/**
 * Le contrôleur prêt à brancher sur une route, qui lit le paramètre `path` :
 *
 *   Route.get('/uploads/{path*}', serveUploads(config.uploads));
 *
 * Le routeur a déjà décodé le paramètre : "..%2Fsecret.txt" arrive ici comme
 * "../secret.txt", et serveFile le refuse.
 */
export function serveUploads(uploads: UploadsConfig): Controller<{ path: string }> {
  return ({ params }) => serveFile(params.path, uploads);
}
