import { UnprocessableError, type Schema } from "@carnet/framework";
import { MAX_PAGE_SIZE } from "./schemas.js";

/**
 * Valide la query string (?size=20&offset=40) avec un schéma, sinon 422.
 * Utilisée par : readPageQuery (pagination.ts).
 */
export function readQuery<T>(schema: Schema<T>, query: URLSearchParams): T {
  const result = schema.parse(Object.fromEntries(query));
  if (!result.ok) throw new UnprocessableError(result.errors);
  return result.value;
}

/**
 * Ramène la taille de page à MAX_PAGE_SIZE au lieu de la refuser (?size=1000 donne 50).
 * Utilisée par : readPageQuery (pagination.ts).
 */
export function clampPageSize<T extends { readonly size: number }>(page: T): T {
  return { ...page, size: Math.min(page.size, MAX_PAGE_SIZE) };
}

/**
 * Valide la query d'une liste et plafonne la taille de page.
 * Utilisée par : listJourneysV1, listJourneysV2 (controllers/journeys.ts), listJourneyComments (comments/controllers.ts).
 */
export function readPageQuery<T extends { readonly size: number }>(
  schema: Schema<T>,
  query: URLSearchParams,
): T {
  return clampPageSize(readQuery(schema, query));
}
