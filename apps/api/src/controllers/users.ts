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
import { fileUrl } from "../files.js";

const profileRow = v.object({
  id: v.number(),
  email: v.string(),
  display_name: v.string(),
  role: v.string(),
  avatar_path: v.string().nullable(),
});

const AVATAR_FIELD = "avatar";

const FORM_FIELDS_BYTES = 64 * 1024;

/**
 * Met une ligne users au format JSON du profil.
 * Utilisée par : loadProfile (controllers/users.ts).
 */
function toProfile(user: Infer<typeof profileRow>): Record<string, unknown> {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    avatarUrl: fileUrl(user.avatar_path),
  };
}

/**
 * Lit le profil d'un compte, ou 401 si le compte n'existe plus.
 * Utilisée par : me, updateProfile, uploadAvatar (controllers/users.ts).
 */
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
 * Renvoie le profil de la personne connectée.
 * Utilisée par : la route GET /me (routes.ts).
 */
export async function me(ctx: Context): Promise<HttpResponse> {
  if (ctx.user === null) {
    throw new UnauthorizedError("Authentication required");
  }
  return json(await loadProfile(ctx.db, Number(ctx.user.id)));
}

/** Utilisée par : la route PATCH /me (routes.ts). */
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

  return json(await loadProfile(db, userId));
};

/** Utilisée par : la route PUT /me/avatar (routes.ts). */
export function uploadAvatar(uploads: UploadsConfig): Controller {
  return async ({ req, user, db }) => {
    if (user === null) throw new UnauthorizedError("Authentication required");

    const form = await readMultipart(req, uploads.maxBytes + FORM_FIELDS_BYTES);

    const avatars = form.files.filter((file) => file.field === AVATAR_FIELD);
    if (avatars.length > 1)
      throw new BadRequestError("Only one avatar image is allowed");
    const [avatar] = avatars;
    if (avatar === undefined) {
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

const avatarRow = v.object({ avatar_path: v.string().nullable() });

/** Utilisée par : la route GET /users/{userId}/avatar (routes.ts). */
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
