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

/**
 * Renvoie l'id de la personne connectée en nombre, ou null.
 * Utilisée par : listJourneysV1, listJourneysV2, showJourneyV1, showJourneyV2 (controllers/journeys.ts), createComment, listJourneyComments, deleteComment, streamJourneyActivity (comments/controllers.ts).
 */
export function viewerId(ctx: Pick<Context, "user">): number | null {
  return ctx.user === null ? null : Number(ctx.user.id);
}

/**
 * Met un carnet au format de la liste v1.
 * Utilisée par : listJourneysV1, toV2 (controllers/journeys.ts).
 */
function toV1(row: JourneyListRow) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    createdAt: row.created_at,
    stepCount: row.step_count,
  };
}

/**
 * Met un carnet au format de la liste v2 : la v1, plus l'auteur, la couverture, les tags et la date de modification.
 * Utilisée par : listJourneysV2 (controllers/journeys.ts).
 */
function toV2(row: JourneyListRow, tags: string[]) {
  return {
    ...toV1(row),
    author: { id: row.author_id, displayName: row.author_name },
    coverUrl: fileUrl(row.cover_path),
    tags,
    updatedAt: row.updated_at,
  };
}

/** Utilisée par : la route GET /v1/journeys (routes.ts). */
export async function listJourneysV1(ctx: Context): Promise<HttpResponse> {
  const filters = readPageQuery(listJourneysQuery, ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  return json({ ...page, items: page.items.map(toV1) });
}

/** Utilisée par : la route GET /v2/journeys (routes.ts). */
export async function listJourneysV2(ctx: Context): Promise<HttpResponse> {
  const filters = readPageQuery(listJourneysQuery, ctx.query);
  const page = await listJourneys(ctx.db, filters, viewerId(ctx));
  const tags = await tagsByJourney(
    ctx.db,
    page.items.map((row) => row.id),
  );
  return json({
    ...page,
    items: page.items.map((row) => toV2(row, tags.get(row.id) ?? [])),
  });
}

type JourneyParams = { journeyId: string };

const MAX_INTEGER = 2_147_483_647;

/**
 * Lit l'id du carnet dans le chemin, ou 404 s'il est invalide ou trop grand pour PostgreSQL.
 * Utilisée par : showJourneyV1, showJourneyV2 (controllers/journeys.ts), createComment, listJourneyComments, deleteComment, streamJourneyActivity (comments/controllers.ts).
 */
export function readJourneyId(raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) throw journeyNotFound();
  const id = Number(raw);
  if (id > MAX_INTEGER) throw journeyNotFound();
  return id;
}

/** Utilisée par : readJourneyId, showJourneyV1, showJourneyV2 (controllers/journeys.ts), createComment, listJourneyComments, streamJourneyActivity (comments/controllers.ts). */
export function journeyNotFound(): NotFoundError {
  return new NotFoundError("Journey not found");
}

/**
 * Met une étape au format de la réponse.
 * Utilisée par : toDetail (controllers/journeys.ts).
 */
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

/**
 * Met un carnet et ses étapes au format commun aux détails v1 et v2.
 * Utilisée par : showJourneyV1, showJourneyV2 (controllers/journeys.ts).
 */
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

/** Utilisée par : la route GET /v1/journeys/{journeyId} (routes.ts). */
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

/** Utilisée par : la route GET /v2/journeys/{journeyId} (routes.ts). */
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

const FORM_FIELDS_BYTES = 64 * 1024;

const COVER_FIELD = "cover";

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

/** Utilisée par : la route POST /journeys (routes.ts). */
export function createJourney(uploads: UploadsConfig): Controller {
  return async ({ req, user, db }) => {
    if (user === null) throw new UnauthorizedError();

    const form = await readMultipart(req, uploads.maxBytes + FORM_FIELDS_BYTES);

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

/** Utilisée par : la route PATCH /journeys/{journeyId} (routes.ts). */
export const updateJourney: Controller<
  { journeyId: string },
  UpdateJourneyBody
> = async ({ user, db, params, body }) => {
  if (user === null) throw new UnauthorizedError();
  const journeyId = await findOwnedJourney(db, params.journeyId, user);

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

/** Utilisée par : la route DELETE /journeys/{journeyId} (routes.ts). */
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

/**
 * Met une ligne journeys au format JSON renvoyé après une création ou une modification.
 * Utilisée par : createJourney, updateJourney (controllers/journeys.ts).
 */
function toJourney(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row["id"],
    authorId: row["author_id"],
    title: row["title"],
    summary: row["summary"],
    visibility: row["visibility"],
    coverUrl: fileUrl(row["cover_path"]),
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
  };
}
