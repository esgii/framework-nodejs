import {
  json,
  NotFoundError,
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
import {
  findJourney,
  findJourneyDetail,
  listJourneys,
  stepsOf,
  tagsByJourney,
  type CommentRow,
  type JourneyListRow,
  type JourneyRow,
  type StepRow,
} from "./queries.js";

/** Le kernel ne valide que le corps : la query est validée ici, même format d'erreur (422). */
function readListQuery(query: URLSearchParams): ListJourneysQuery {
  const result = listJourneysQuery.parse(Object.fromEntries(query));
  if (!result.ok) throw new UnprocessableError(result.errors);
  // Une taille trop grande est ramenée au maximum, pas refusée (§ 3.4, APP-42).
  return { ...result.value, size: Math.min(result.value.size, MAX_PAGE_SIZE) };
}

/** L'id de la personne connectée, ou null. Le jeton range l'id en texte ("42"). */
function viewerId(ctx: Pick<Context, "user">): number | null {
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

// ─── Détail d'un carnet (APP-23) ──────────────────────────────────────────

/** Les paramètres du chemin /journeys/{journeyId}. */
type JourneyParams = { journeyId: string };

/** Le plus grand nombre qu'une colonne integer de PostgreSQL peut contenir. */
const MAX_INTEGER = 2_147_483_647;

/**
 * L'id du chemin, en nombre. "abc", "0", "-1" ou un nombre trop grand ne peuvent désigner
 * aucun carnet : 404, comme un carnet qui n'existe pas (et pas une 500 de PostgreSQL).
 */
function readJourneyId(raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) throw journeyNotFound();
  const id = Number(raw);
  if (id > MAX_INTEGER) throw journeyNotFound();
  return id;
}

/**
 * Même réponse pour un carnet qui n'existe pas et pour le carnet privé de quelqu'un d'autre (§ 2.9) :
 * sinon, on pourrait deviner quels identifiants existent.
 */
function journeyNotFound(): NotFoundError {
  return new NotFoundError("Journey not found");
}

/** Une étape, telle que le client la reçoit. */
function toStep(row: StepRow) {
  return {
    id: row.step_id,
    title: row.step_title,
    description: row.step_description,
    photoUrl: fileUrl(row.step_photo_path),
    position: row.step_position,
    date: row.step_date,
  };
}

/** Un commentaire, tel que le client le reçoit : texte brut, à échapper par celui qui l'affiche. */
function toComment(row: CommentRow) {
  return {
    id: row.comment_id,
    content: row.comment_content,
    createdAt: row.comment_created_at,
    author: { id: row.comment_author_id, displayName: row.comment_author_name },
  };
}

/** Les champs du carnet communs à la v1 et à la v2 du détail. */
function toDetail(journey: JourneyRow, steps: StepRow[]) {
  return {
    id: journey.id,
    title: journey.title,
    summary: journey.summary,
    coverUrl: fileUrl(journey.cover_path),
    createdAt: journey.created_at,
    updatedAt: journey.updated_at,
    author: { id: journey.author_id, displayName: journey.author_name },
    steps: steps.map(toStep),
  };
}

/**
 * GET /v1/journeys/{journeyId} : le carnet, ses étapes triées par position,
 * son auteur et le nombre de commentaires (§ 3.2).
 */
export async function showJourneyV1(
  ctx: Context<JourneyParams>,
): Promise<HttpResponse> {
  const id = readJourneyId(ctx.params.journeyId);
  const journey: JourneyListRow | null = await findJourney(
    ctx.db,
    id,
    viewerId(ctx),
  );
  if (journey === null) throw journeyNotFound();

  const steps = await stepsOf(ctx.db, id);
  return json({
    ...toDetail(journey, steps),
    commentCount: journey.comment_count,
  });
}

/**
 * GET /v2/journeys/{journeyId} : la v1, plus les commentaires,
 * le tout en un seul aller-retour avec la base (§ 3.3).
 */
export async function showJourneyV2(
  ctx: Context<JourneyParams>,
): Promise<HttpResponse> {
  const id = readJourneyId(ctx.params.journeyId);
  const detail = await findJourneyDetail(ctx.db, id, viewerId(ctx));
  if (detail === null) throw journeyNotFound();

  return json({
    ...toDetail(detail.journey, detail.steps),
    commentCount: detail.comments.length,
    comments: detail.comments.map(toComment),
  });
}
