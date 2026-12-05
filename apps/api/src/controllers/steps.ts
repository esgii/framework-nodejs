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
import { findOwnedJourney, parseId } from "./ownership.js";
import { journeyRoom, type Activity } from "../activity.js";
import { fileUrl } from "../files.js";

/** Place laissée aux champs texte du formulaire, en plus de la photo (voir journeys.ts). */
const FORM_FIELDS_BYTES = 64 * 1024;

/** Le nom du champ du formulaire qui porte la photo de l'étape. */
const PHOTO_FIELD = "photo";

/** Les identifiants des étapes d'un carnet, dans l'ordre d'affichage. */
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
 * Donne aux étapes les positions 1, 2, 3… dans l'ordre de `ids`.
 * Seules les étapes dont la position change sont mises à jour.
 * À appeler dans une transaction : si une mise à jour échoue, aucune n'est gardée.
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

/**
 * APP-25 : POST /journeys/{journeyId}/steps, en multipart/form-data (§ 3.2).
 * Champs texte : title, description, position, date (schéma createStepBody). Fichier facultatif : photo.
 *
 * 1. le carnet doit appartenir à l'utilisateur du jeton, sinon 404 (findOwnedJourney) ;
 * 2. lire et valider le formulaire (415, 413, 422), AVANT d'écrire la photo ;
 * 3. ranger la photo sous un nom généré (FIL-02) ;
 * 4. dans une transaction : insérer l'étape à sa position et décaler les suivantes.
 *
 * Les positions restent toujours 1, 2, 3… sans trou : une position trop grande (10 pour
 * un carnet de 3 étapes) place l'étape à la fin, en 4.
 */
export function createStep(
  uploads: UploadsConfig,
  activity: Activity,
): Controller<{ journeyId: string }> {
  return async ({ req, user, db, params }) => {
    if (user === null) throw new UnauthorizedError();
    // Vérifiée en premier : on ne lit pas le formulaire d'une personne qui n'a pas le droit d'écrire ici.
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
      // Entre 1 et « juste après la dernière » : jamais de trou dans la numérotation.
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

      // La nouvelle étape prend sa place ; celles d'après descendent d'un cran.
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

    // BON-01 : les lecteurs du carnet voient la nouvelle étape en direct, une fois la transaction validée.
    activity.publish(journeyRoom(journeyId), {
      event: "step.created",
      data: step,
    });
    return created(step);
  };
}

/**
 * APP-26 : PATCH /journeys/{journeyId}/steps/{stepId}/position, corps JSON { position } (§ 3.2).
 * Le corps est validé par le kernel avec moveStepBody (422) avant d'arriver ici.
 *
 * 1. le carnet doit appartenir à l'utilisateur du jeton, sinon 404 ;
 * 2. dans une transaction (QB-08) : sortir l'étape de la liste, la remettre à sa nouvelle
 *    place, puis renuméroter 1, 2, 3… Les étapes entre l'ancienne et la nouvelle place
 *    se décalent d'un cran ; les autres ne bougent pas.
 *
 * Une étape d'un autre carnet, ou inexistante : 404. Position trop grande : la dernière place.
 * Pourquoi une transaction : si une mise à jour échoue au milieu, aucune position n'est gardée,
 * donc jamais deux étapes à la même place ni de trou.
 */
export const moveStep: Controller<
  { journeyId: string; stepId: string },
  MoveStepBody
> = async ({ user, db, params, body }) => {
  if (user === null) throw new UnauthorizedError();
  const journeyId = await findOwnedJourney(db, params.journeyId, user);
  const stepId = parseId(params.stepId);

  const position = await transaction(db, async (trx) => {
    const ids = await orderedStepIds(trx, journeyId);
    // L'étape doit faire partie de CE carnet : une étape d'un autre carnet est « introuvable ».
    if (stepId === null || !ids.includes(stepId))
      throw new NotFoundError("Step not found");
    const current = new Map(ids.map((id, index) => [id, index + 1]));

    // Entre 1 et la dernière place (l'étape fait déjà partie des ids).
    const target = Math.min(body.position, ids.length);
    const reordered = ids.filter((id) => id !== stepId);
    reordered.splice(target - 1, 0, stepId);
    await renumberSteps(trx, reordered, current);
    return target;
  });

  return json({ id: stepId, journeyId, position });
};
