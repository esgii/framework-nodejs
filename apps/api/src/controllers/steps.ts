import {
  BadRequestError,
  created,
  from,
  json,
  NotFoundError,
  insert,
  readMultipart,
  saveUpload,
  transaction,
  UnauthorizedError,
  UnprocessableError,
  update,
  v,
  type Controller,
  type DbHandle,
  type UploadsConfig,
} from "@carnet/framework";
import { createStepBody, type MoveStepBody } from "../schemas.js";
import { parseId } from "./ids.js";
import { findOwnedJourney } from "./ownership.js";
import { journeyRoom, type Activity } from "../activity.js";
import { fileUrl } from "../files.js";

const FORM_FIELDS_BYTES = 64 * 1024;

const PHOTO_FIELD = "photo";

/** Utilisée par : createStep, moveStep (controllers/steps.ts). */
async function orderedStepIds(
  db: DbHandle,
  journeyId: number,
): Promise<number[]> {
  const rows = await from("steps")
    .select("id")
    .where("journey_id", "=", journeyId)
    .orderBy("position")
    .orderBy("id")
    .all(db, v.object({ id: v.number() }));
  return rows.map((row) => row.id);
}

/**
 * Renumérote les étapes 1, 2, 3… dans l'ordre donné, en ne mettant à jour que celles qui changent.
 * Utilisée par : createStep, moveStep (controllers/steps.ts).
 */
export async function renumberSteps(
  trx: DbHandle,
  ids: readonly number[],
  current: ReadonlyMap<number, number>,
): Promise<void> {
  for (const [index, stepId] of ids.entries()) {
    const position = index + 1;
    if (current.get(stepId) !== position) {
      await update("steps").set({ position }).where("id", "=", stepId).run(trx);
    }
  }
}

/** Utilisée par : la route POST /journeys/{journeyId}/steps (routes.ts). */
export function createStep(
  uploads: UploadsConfig,
  activity: Activity,
): Controller<{ journeyId: string }> {
  return async ({ req, user, db, params }) => {
    if (user === null) throw new UnauthorizedError();
    const journeyId = await findOwnedJourney(db, params.journeyId, user);

    const form = await readMultipart(req, uploads.maxBytes + FORM_FIELDS_BYTES);
    const fields = createStepBody.parse(form.fields);
    if (!fields.ok) throw new UnprocessableError(fields.errors);

    const photos = form.files.filter((file) => file.field === PHOTO_FIELD);
    if (photos.length > 1)
      throw new BadRequestError("Only one photo is allowed");
    const [photo] = photos;
    const stored =
      photo === undefined ? null : await saveUpload(photo, uploads);

    const { title, description, date } = fields.value;
    const step = await transaction(db, async (trx) => {
      const ids = await orderedStepIds(trx, journeyId);
      const current = new Map(ids.map((stepId, index) => [stepId, index + 1]));
      const position = Math.min(fields.value.position, ids.length + 1);

      const { rows } = await insert("steps", {
        journey_id: journeyId,
        title,
        description,
        position,
        date: date ?? null,
        photo_path: stored?.name ?? null,
      })
        .returning("id")
        .run(trx);
      const stepId = Number(rows[0]?.["id"]);

      const reordered = [...ids];
      reordered.splice(position - 1, 0, stepId);
      await renumberSteps(
        trx,
        reordered,
        new Map([...current, [stepId, position]]),
      );

      return {
        id: stepId,
        journeyId,
        title,
        description,
        position,
        date: date ?? null,
        photoUrl: fileUrl(stored?.name ?? null),
      };
    });

    activity.publish(journeyRoom(journeyId), {
      event: "step.created",
      data: step,
    });
    return created(step);
  };
}

/** Utilisée par : la route PATCH /journeys/{journeyId}/steps/{stepId}/position (routes.ts). */
export const moveStep: Controller<
  { journeyId: string; stepId: string },
  MoveStepBody
> = async ({ user, db, params, body }) => {
  if (user === null) throw new UnauthorizedError();
  const journeyId = await findOwnedJourney(db, params.journeyId, user);
  const stepId = parseId(params.stepId);

  const position = await transaction(db, async (trx) => {
    const ids = await orderedStepIds(trx, journeyId);
    if (stepId === null || !ids.includes(stepId))
      throw new NotFoundError("Step not found");
    const current = new Map(ids.map((id, index) => [id, index + 1]));

    const target = Math.min(body.position, ids.length);
    const reordered = ids.filter((id) => id !== stepId);
    reordered.splice(target - 1, 0, stepId);
    await renumberSteps(trx, reordered, current);
    return target;
  });

  return json({ id: stepId, journeyId, position });
};
