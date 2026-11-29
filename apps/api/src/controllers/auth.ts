import {
    ConflictError,
    created,
    hashPassword,
    insert,
    isUniqueViolation,
    UnprocessableError,
    v,
    type Context,
    type HttpResponse,
} from "@carnet/framework";
import { config } from "../config.js";
import { db } from "../database.js";
import { registerBody } from "../schemas.js";

/** La ligne renvoyée par RETURNING : vérifiée comme toute donnée venue de la base. */
const userRow = v.object({
    id: v.number(),
    email: v.string(),
    display_name: v.string(),
    role: v.string(),
});

/**
 * POST /v1/auth/register : crée un compte (§ 3.1).
 * - corps validé par registerBody (422 champ par champ) ;
 * - mot de passe haché avant l'enregistrement, jamais stocké ni renvoyé en clair ;
 * - email déjà pris : 409 avec un message neutre.
 */
export async function register(ctx: Context): Promise<HttpResponse> {
    const input = registerBody.parse(ctx.body);
    if (!input.ok) {
        throw new UnprocessableError(input.errors);
    }
    const { email, password, displayName } = input.value;

    const passwordHash = await hashPassword(password, config.auth.bcryptCost);

    let rows: Record<string, unknown>[];
    try {
        // Pas de vérification « l'email existe-t-il ? » avant : la contrainte UNIQUE
        // de la base tranche, même si deux inscriptions arrivent en même temps.
        ({ rows } = await insert("users", {
            // En minuscules : A@x.fr et a@x.fr sont le même compte.
            email: email.toLowerCase(),
            password_hash: passwordHash,
            display_name: displayName,
        })
            // Le hash n'est pas dans RETURNING : il ne peut pas repartir vers le client.
            .returning("id", "email", "display_name", "role")
            .run(db()));
    } catch (error: unknown) {
        if (isUniqueViolation(error)) {
            // Message neutre : il ne dit pas « cet email a déjà un compte ».
            throw new ConflictError("Registration failed");
        }
        throw error;
    }

    const user = userRow.parse(rows[0]);
    if (!user.ok) {
        // La base n'a pas renvoyé la ligne attendue : un bug, donc une 500.
        throw new Error("Unexpected row returned by INSERT INTO users");
    }

    return created({
        id: user.value.id,
        email: user.value.email,
        displayName: user.value.display_name,
        role: user.value.role,
    });
}
