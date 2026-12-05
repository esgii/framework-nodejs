import { url } from "@carnet/framework";

/**
 * Le nom d'un fichier rangé par saveUpload → son URL publique (APP-30, § 2.8).
 *
 *   fileUrl("3f2b…-….png") → "/v1/files/3f2b…-….png"
 *   fileUrl(null)          → null (pas d'image)
 *
 * L'URL est générée par le NOM de la route (« public.files.show », RTE-08) :
 * si le chemin de la route change, toutes les URL suivent sans rien modifier ailleurs.
 * Accepte unknown : les colonnes lues sans décodeur (row["cover_path"]) sont vérifiées ici.
 */
export function fileUrl(name: unknown): string | null {
  return typeof name === "string" && name !== ""
    ? url("public.files.show", { path: name })
    : null;
}
