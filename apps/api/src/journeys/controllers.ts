import {
  json,
  UnprocessableError,
  type Context,
  type HttpResponse,
} from "@carnet/framework";
import {
  listJourneysQuery,
  MAX_PAGE_SIZE,
  type ListJourneysQuery,
} from "../schemas.ts";
import { listJourneys, type JourneyListRow } from "./queries.ts";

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

/** GET /v1/journeys */
export async function listJourneysV1(ctx: Context): Promise<HttpResponse> {
  const filters = readListQuery(ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  return json({ ...page, items: page.items.map(toV1) });
}
