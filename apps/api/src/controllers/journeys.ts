import {
    BadRequestError,
    created,
    insert,
    readMultipart,
    saveUpload,
    UnauthorizedError,
    UnprocessableError,
    type Controller,
    type UploadsConfig,
} from "@carnet/framework";
import { createJourneyBody } from "../schemas.js";

/**
 * Place laissée aux champs texte du formulaire, en plus du fichier lui-même :
 * le corps entier peut dépasser uploads.maxBytes de cette marge, pas plus.
 */
const FORM_FIELDS_BYTES = 64 * 1024;

/** Le nom du champ du formulaire qui porte l'image de couverture. */
const COVER_FIELD = "cover";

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
        if (covers.length > 1) throw new BadRequestError("Only one cover image is allowed");
        const [cover] = covers;
        const stored = cover === undefined ? null : await saveUpload(cover, uploads);

        const { rows } = await insert("journeys", {
            author_id: Number(user.id),
            title: fields.value.title,
            summary: fields.value.summary,
            visibility: fields.value.visibility,
            cover_path: stored?.name ?? null,
        })
            .returning("id", "author_id", "title", "summary", "visibility", "cover_path", "created_at", "updated_at")
            .run(db);

        return created(toJourney(rows[0] ?? {}));
    };
}

/** Une ligne de journeys → le JSON renvoyé au client (noms en camelCase, comme les schémas). */
function toJourney(row: Record<string, unknown>): Record<string, unknown> {
    return {
        id: row["id"],
        authorId: row["author_id"],
        title: row["title"],
        summary: row["summary"],
        visibility: row["visibility"],
        coverPath: row["cover_path"],
        createdAt: row["created_at"],
        updatedAt: row["updated_at"],
    };
}
