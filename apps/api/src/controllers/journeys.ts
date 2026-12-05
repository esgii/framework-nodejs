import {
  BadRequestError,
  created,
  deleteFrom,
  insert,
  json,
  noContent,
  readMultipart,
  saveUpload,
  UnauthorizedError,
  UnprocessableError,
  update,
  type Controller,
  type UploadsConfig,
} from "@carnet/framework";
import { createJourneyBody, type UpdateJourneyBody } from "../schemas.js";
import { findOwnedJourney } from "./ownership.js";
import { fileUrl } from "../files.js";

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
