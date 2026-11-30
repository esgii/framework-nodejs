import {
  json,
  UnprocessableError,
  url,
  type Context,
  type HttpResponse,
} from "@carnet/framework";
import {
  listJourneysQuery,
  MAX_PAGE_SIZE,
  type ListJourneysQuery,
} from "../schemas.js";
import { listJourneys, tagsByJourney, type JourneyListRow } from "./queries.js";

/** Le kernel ne valide que le corps : la query est validée ici, même format d'erreur (422). */
function readListQuery(query: URLSearchParams): ListJourneysQuery {
  const result = listJourneysQuery.parse(Object.fromEntries(query));
  if (!result.ok) throw new UnprocessableError(result.errors);
  // Une taille trop grande est ramenée au maximum, pas refusée (§ 3.4, APP-42).
  return { ...result.value, size: Math.min(result.value.size, MAX_PAGE_SIZE) };
}

/** L'id de la personne connectée, ou null. Le jeton range l'id en texte ("42"). */
function viewerId(ctx: Context): number | null {
  return ctx.user === null ? null : Number(ctx.user.id);
}

/** L'URL publique d'un fichier téléversé, générée par le nom de la route (RTE-08) ; null sans fichier. */
function fileUrl(path: string | null): string | null {
  return path === null ? null : url("public.files.show", { path });
}

/** Forme v1 (§ 3.3) : id, titre, résumé, date de création, nombre d'étapes. */
function toV1(row: JourneyListRow) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    createdAt: row.created_at,
    stepCount: row.step_count,
  };
}

/** Forme v2 (§ 3.3) : la v1, plus l'auteur, l'image de couverture, les tags et la date de modification. */
function toV2(row: JourneyListRow, tags: string[]) {
  return {
    ...toV1(row),
    author: { id: row.author_id, displayName: row.author_name },
    coverUrl: fileUrl(row.cover_path),
    tags,
    updatedAt: row.updated_at,
  };
}

/** GET /v1/journeys : carnets publics, plus mes carnets privés si je suis connecté (APP-20). */
export async function listJourneysV1(ctx: Context): Promise<HttpResponse> {
  const filters = readListQuery(ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  return json({ ...page, items: page.items.map(toV1) });
}

/**
 * GET /v2/journeys : mêmes filtres, même tri, même pagination que la v1 (APP-21).
 * Seule la forme des carnets change : un client v1 continue de fonctionner.
 */
export async function listJourneysV2(ctx: Context): Promise<HttpResponse> {
  const filters = readListQuery(ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  // Une seule requête pour les tags de toute la page.
  const tags = await tagsByJourney(
    ctx.db,
    page.items.map((row) => row.id),
  );
  return json({
    ...page,
    items: page.items.map((row) => toV2(row, tags.get(row.id) ?? [])),
  });
}
