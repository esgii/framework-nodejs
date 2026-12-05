import { UnprocessableError, type Schema } from "@carnet/framework";
import { MAX_PAGE_SIZE } from "./schemas.js";

/**
 * Les règles communes à toutes les listes de l'app.
 * Chaque contrôleur de liste écrit : const filters = readPageQuery(schema, ctx.query);
 */

/**
 * Valide les paramètres de la query (?size=20&offset=40…) avec le schéma de la liste.
 * Le kernel ne valide que le corps : la query est validée ici, avec le même format d'erreur (422).
 */
export function readQuery<T>(schema: Schema<T>, query: URLSearchParams): T {
  // Object.fromEntries : { size: "20", offset: "40" }. Toutes les valeurs sont des chaînes,
  // d'où coerce dans les schémas pour les nombres.
  const result = schema.parse(Object.fromEntries(query));
  if (!result.ok) throw new UnprocessableError(result.errors);
  return result.value;
}

/**
 * Ramène la taille de page au maximum : ?size=1000 donne 50.
 * Le sujet demande de ramener, pas de refuser : le client reçoit quand même une page,
 * et la réponse contient la taille réellement appliquée ("size": 50).
 */
export function clampPageSize<T extends { readonly size: number }>(page: T): T {
  return { ...page, size: Math.min(page.size, MAX_PAGE_SIZE) };
}

/** Les deux à la suite : la forme à utiliser dans tous les contrôleurs de liste. */
export function readPageQuery<T extends { readonly size: number }>(
  schema: Schema<T>,
  query: URLSearchParams,
): T {
  return clampPageSize(readQuery(schema, query));
}
