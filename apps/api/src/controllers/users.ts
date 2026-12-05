import {
  BadRequestError,
  from,
  json,
  NotFoundError,
  readMultipart,
  saveUpload,
  serveFile,
  UnauthorizedError,
  UnprocessableError,
  update,
  url,
  v,
  type Context,
  type Controller,
  type DbHandle,
  type HttpResponse,
  type Infer,
  type UploadsConfig,
} from "@carnet/framework";
import type { UpdateProfileBody } from "../schemas.js";
import { parseId } from "./ownership.js";

/** Ce que le profil lit dans la base. Jamais le hash du mot de passe. */
const profileRow = v.object({
  id: v.number(),
  email: v.string(),
  display_name: v.string(),
  role: v.string(),
  avatar_path: v.string().nullable(),
});

/** Le champ du formulaire qui porte l'image de profil. */
const AVATAR_FIELD = "avatar";

/** Place laissée en plus du fichier pour l'enveloppe du multipart (frontières, en-têtes de partie). */
const FORM_FIELDS_BYTES = 64 * 1024;

/** Une ligne de users → le JSON renvoyé au client. Même forme pour GET, PATCH /me et PUT /me/avatar. */
function toProfile(user: Infer<typeof profileRow>): Record<string, unknown> {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    // Le chemin sur le disque reste secret : le client reçoit l'URL de la route qui sert l'image.
    avatarUrl:
      user.avatar_path === null
        ? null
        : url("public.users.avatar", { userId: user.id }),
  };
}

/** Le profil du compte `userId` ; 401 si le compte a été supprimé alors que le jeton est encore valide. */
async function loadProfile(
  db: DbHandle,
  userId: number,
): Promise<Record<string, unknown>> {
  const user = await from("users")
    .select("id", "email", "display_name", "role", "avatar_path")
    .where("id", "=", userId)
    .first(db, profileRow);
  if (user === null) {
    throw new UnauthorizedError("Account not found");
  }
  return toProfile(user);
}
/**
 * GET /v1/me : le compte associé au jeton (APP-12, § 3.1).
 * L'identifiant vient du jeton (ctx.user, rempli par authenticate), jamais de la requête :
 * personne ne peut lire le profil d'un autre en changeant un paramètre.
 */
export async function me(ctx: Context): Promise<HttpResponse> {
  // authenticate a déjà refusé une requête sans jeton ; ce test rassure TypeScript.
  if (ctx.user === null) {
    throw new UnauthorizedError("Authentication required");
  }
  return json(await loadProfile(ctx.db, Number(ctx.user.id)));
}

/**
 * PATCH /v1/me : change le nom affiché (APP-13, § 3.1).
 * Le kernel a déjà validé le corps avec updateProfileBody (422 sinon) :
 * un « role » ou un « id » envoyé par le client n'est pas dans le schéma et a disparu.
 */
export const updateProfile: Controller<
  Record<string, string>,
  UpdateProfileBody
> = async ({ user, db, body }) => {
  if (user === null) throw new UnauthorizedError("Authentication required");
  const userId = Number(user.id);

  await update("users")
    .set({ display_name: body.displayName, updated_at: new Date() })
    .where("id", "=", userId)
    .run(db);

  // On relit le profil : la réponse a exactement la même forme que GET /me.
  return json(await loadProfile(db, userId));
};

/**
 * PUT /v1/me/avatar : envoie l'image de profil, en multipart/form-data, champ « avatar » (APP-13, § 3.1).
 *
 * 1. lire le formulaire (415 si ce n'est pas du multipart, 413 si trop gros) ;
 * 2. exactement un fichier « avatar » : aucun → 422, plusieurs → 400 ;
 * 3. le ranger sous un nom généré (FIL-02 : 415 type refusé, 413 trop gros) ;
 * 4. enregistrer ce nom dans users.avatar_path, pour l'utilisateur DU JETON.
 *
 * PUT et pas POST : on remplace l'avatar, on n'en ajoute pas un de plus.
 * Une fabrique, comme createJourney : le contrôleur a besoin de la config des uploads.
 */
export function uploadAvatar(uploads: UploadsConfig): Controller {
  return async ({ req, user, db }) => {
    if (user === null) throw new UnauthorizedError("Authentication required");

    const form = await readMultipart(req, uploads.maxBytes + FORM_FIELDS_BYTES);

    const avatars = form.files.filter((file) => file.field === AVATAR_FIELD);
    if (avatars.length > 1)
      throw new BadRequestError("Only one avatar image is allowed");
    const [avatar] = avatars;
    if (avatar === undefined) {
      // Même format qu'une erreur du validateur : un détail par champ.
      throw new UnprocessableError([
        {
          field: AVATAR_FIELD,
          code: "required",
          message: "An image file is required",
        },
      ]);
    }

    const stored = await saveUpload(avatar, uploads);
    const userId = Number(user.id);
    await update("users")
      .set({ avatar_path: stored.name, updated_at: new Date() })
      .where("id", "=", userId)
      .run(db);

    return json(await loadProfile(db, userId));
  };
}

/** Ce qu'il faut pour servir un avatar : seulement le nom du fichier. */
const avatarRow = v.object({ avatar_path: v.string().nullable() });

/**
 * GET /v1/users/{userId}/avatar : sert l'image de profil, en flux (FIL-03).
 * Compte inconnu, identifiant illisible ou compte sans avatar : la même 404.
 * Le nom du fichier vient de la base (généré par saveUpload), jamais de l'URL :
 * le client ne peut pas demander un autre fichier du dossier.
 */
export function showAvatar(
  uploads: UploadsConfig,
): Controller<{ userId: string }> {
  return async ({ params, db }) => {
    const userId = parseId(params.userId);
    const user =
      userId === null
        ? null
        : await from("users")
            .select("avatar_path")
            .where("id", "=", userId)
            .first(db, avatarRow);
    if (user === null || user.avatar_path === null) {
      throw new NotFoundError("Avatar not found");
    }
    return serveFile(user.avatar_path, uploads);
  };
}
