import {
  BadRequestError,
  created,
  deleteFrom,
  insert,
  json,
  noContent,
  NotFoundError,
  readMultipart,
  saveUpload,
  UnauthorizedError,
  UnprocessableError,
  update,
  type Context,
  type Controller,
  type HttpResponse,
  type UploadsConfig,
} from "@carnet/framework";
import {
  createJourneyBody,
  listJourneysQuery,
  type UpdateJourneyBody,
} from "../schemas.js";
import {
  findJourney,
  findJourneyDetail,
  listJourneys,
  stepsOf,
  tagsByJourney,
  type JourneyListRow,
  type JourneyRow,
  type StepRow,
} from "../queries/journeys.js";
import { findOwnedJourney } from "./ownership.js";
import { fileUrl } from "../files.js";
import { readPageQuery } from "../pagination.js";
import { toComment } from "../comments/present.js";

/** L'id de la personne connectée, ou null. Le jeton range l'id en texte ("42"). */
export function viewerId(ctx: Pick<Context, "user">): number | null {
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
  const filters = readPageQuery(listJourneysQuery, ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  return json({ ...page, items: page.items.map(toV1) });
}

/**
 * GET /v2/journeys : mêmes filtres, même tri, même pagination que la v1 (APP-21).
 * Seule la forme des carnets change : un client v1 continue de fonctionner.
 */
export async function listJourneysV2(ctx: Context): Promise<HttpResponse> {
  const filters = readPageQuery(listJourneysQuery, ctx.query);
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
export function readJourneyId(raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) throw journeyNotFound();
  const id = Number(raw);
  if (id > MAX_INTEGER) throw journeyNotFound();
  return id;
}

/**
 * Même réponse pour un carnet qui n'existe pas et pour le carnet privé de quelqu'un d'autre (§ 2.9) :
 * sinon, on pourrait deviner quels identifiants existent.
 */
export function journeyNotFound(): NotFoundError {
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

// ─── Écriture : création, modification, suppression ──────────────────────

/**
 * Place laissée aux champs texte du formulaire, en plus du fichier lui-même :
 * le corps entier peut dépasser uploads.maxBytes de cette marge, pas plus.
 */
const FORM_FIELDS_BYTES = 64 * 1024;

/** Le nom du champ du formulaire qui porte l'image de couverture. */
const COVER_FIELD = "cover";

/** Les colonnes renvoyées après une écriture sur journeys. */
const JOURNEY_COLUMNS = [
  "id",
  "author_id",
  "title",
  "summary",
  "visibility",
  "cover_path",
  "created_at",
  "updated_at",
];

/**
 * APP-22 : POST /journeys, en multipart/form-data (§ 3.2).
 * Champs texte : title, summary, visibility (schéma createJourneyBody). Fichier facultatif : cover.
 *
 * Dans l'ordre :
 * 1. lire le formulaire (415 si ce n'est pas du multipart, 413 si trop gros) ;
 * 2. valider les champs texte (422) : AVANT d'écrire le fichier, pour ne rien laisser sur le disque ;
 * 3. ranger la couverture sous un nom généré (FIL-02 : 415 type refusé, 413 trop gros) ;
 * 4. insérer le carnet avec author_id = l'utilisateur du jeton, jamais une valeur du corps (§ 3.4).
 *
 * Une fabrique : le contrôleur a besoin de la config des uploads, donnée par routes.ts.
 */
export function createJourney(uploads: UploadsConfig): Controller {
  return async ({ req, user, db }) => {
    // La route est dans le groupe authentifié : user est toujours rempli. Garde-fou si on l'en sort.
    if (user === null) throw new UnauthorizedError();

    const form = await readMultipart(req, uploads.maxBytes + FORM_FIELDS_BYTES);

    // Les champs texte d'un formulaire passent par le même validateur que du JSON.
    // Un author_id envoyé dans le formulaire n'est pas dans le schéma : il disparaît.
    const fields = createJourneyBody.parse(form.fields);
    if (!fields.ok) throw new UnprocessableError(fields.errors);

    const covers = form.files.filter((file) => file.field === COVER_FIELD);
    if (covers.length > 1)
      throw new BadRequestError("Only one cover image is allowed");
    const [cover] = covers;
    const stored =
      cover === undefined ? null : await saveUpload(cover, uploads);

    const { rows } = await insert("journeys", {
      author_id: Number(user.id),
      title: fields.value.title,
      summary: fields.value.summary,
      visibility: fields.value.visibility,
      cover_path: stored?.name ?? null,
    })
      .returning(...JOURNEY_COLUMNS)
      .run(db);

    return created(toJourney(rows[0] ?? {}));
  };
}

/**
 * APP-24 : PATCH /journeys/{journeyId}, en JSON (§ 3.2 « mise à jour d'un carnet »).
 * Le kernel a déjà validé le corps avec updateJourneyBody (422 sinon) : chaque champ est facultatif,
 * un author_id envoyé dans le corps n'est pas dans le schéma et disparaît (§ 3.4).
 *
 * 1. le carnet doit appartenir à l'utilisateur du jeton, sinon 404 (findOwnedJourney) ;
 * 2. ne modifier QUE les champs envoyés, et toujours updated_at (la date de modification, § 3.3).
 */
export const updateJourney: Controller<
  { journeyId: string },
  UpdateJourneyBody
> = async ({ user, db, params, body }) => {
  if (user === null) throw new UnauthorizedError();
  const journeyId = await findOwnedJourney(db, params.journeyId, user);

  // Un champ absent du corps vaut undefined : on ne l'écrit pas, la base garde l'ancienne valeur.
  const changes = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  );

  const { rows } = await update("journeys")
    .set({ ...changes, updated_at: new Date() })
    .where("id", "=", journeyId)
    .returning(...JOURNEY_COLUMNS)
    .run(db);

  return json(toJourney(rows[0] ?? {}));
};

/**
 * APP-24 : DELETE /journeys/{journeyId} → 204 sans corps.
 * Suppression physique : la migration a ON DELETE CASCADE sur steps, comments et journey_tags,
 * donc PostgreSQL supprime avec le carnet tout ce qui lui est rattaché, en une seule requête.
 */
export const deleteJourney: Controller<{ journeyId: string }> = async ({
  user,
  db,
  params,
}) => {
  if (user === null) throw new UnauthorizedError();
  const journeyId = await findOwnedJourney(db, params.journeyId, user);
  await deleteFrom("journeys").where("id", "=", journeyId).run(db);
  return noContent();
};

/** Une ligne de journeys → le JSON renvoyé au client (noms en camelCase, comme les schémas). */
function toJourney(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row["id"],
    authorId: row["author_id"],
    title: row["title"],
    summary: row["summary"],
    visibility: row["visibility"],
    // Le nom du fichier sur le disque ne sort pas : le client reçoit l'URL qui sert l'image (APP-30).
    coverUrl: fileUrl(row["cover_path"]),
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
  };
}
