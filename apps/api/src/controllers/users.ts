import {
    from,
    json,
    NotFoundError,
    UnauthorizedError,
    url,
    v,
    type Context,
    type HttpResponse,
} from "@carnet/framework";
import { db } from "../database.js";

/** Ce que le profil lit dans la base. Jamais le hash du mot de passe. */
const profileRow = v.object({
    id: v.number(),
    email: v.string(),
    display_name: v.string(),
    role: v.string(),
    avatar_path: v.string().nullable(),
});

/**
 * GET /v1/me : le compte associé au jeton (§ 3.1).
 * L'identifiant vient du jeton (ctx.user, rempli par authenticate), jamais de la requête :
 * personne ne peut lire le profil d'un autre en changeant un paramètre.
 */
export async function me(ctx: Context): Promise<HttpResponse> {
    // authenticate a déjà refusé une requête sans jeton ; ce test rassure TypeScript.
    if (ctx.user === null) {
        throw new UnauthorizedError("Authentication required");
    }

    const user = await from("users")
        .select("id", "email", "display_name", "role", "avatar_path")
        .where("id", "=", Number(ctx.user.id))
        .first(db(), profileRow);

    // Jeton encore valide, mais le compte a été supprimé depuis.
    if (user === null) {
        throw new UnauthorizedError("Account not found");
    }

    return json({
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        // Le chemin sur le disque reste secret : le client reçoit l'URL de la route qui sert l'image.
        avatarUrl: user.avatar_path === null ? null : url("public.users.avatar", { userId: user.id }),
    });
}

/**
 * GET /v1/users/{userId}/avatar : sert l'image de profil.
 * Le service de fichiers (tickets FIL) n'existe pas encore : pour l'instant, toujours 404.
 * La route est déjà déclarée pour que url("public.users.avatar") puisse générer l'adresse.
 */
export function showAvatar(): never {
    throw new NotFoundError("Avatar not found");
}
