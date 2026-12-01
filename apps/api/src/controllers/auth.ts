import {
    ConflictError,
    created,
    from,
    hashPassword,
    insert,
    isUniqueViolation,
    json,
    signToken,
    UnauthorizedError,
    v,
    verifyPassword,
    type Context,
    type HttpResponse,
} from "@carnet/framework";
import { config } from "../config.js";
import type { LoginBody, RegisterBody } from "../schemas.js";

/** La ligne renvoyée par RETURNING : vérifiée comme toute donnée venue de la base. */
const userRow = v.object({
    id: v.number(),
    email: v.string(),
    display_name: v.string(),
    role: v.string(),
});

/**
 * POST /v1/auth/register : crée un compte (APP-10, § 3.1).
 * Le corps a déjà été validé par registerBody (déclaré sur la route, VAL-07) :
 * ici, body est propre et typé, et une clé non déclarée (author_id, role…) a disparu.
 */
export async function register({ body, db }: Context<Record<string, string>, RegisterBody>): Promise<HttpResponse> {
    const passwordHash = await hashPassword(body.password, config.auth.bcryptCost);

    let rows: Record<string, unknown>[];
    try {
        // Pas de vérification « l'email existe-t-il ? » avant : la contrainte UNIQUE
        // de la base tranche, même si deux inscriptions arrivent en même temps.
        ({ rows } = await insert("users", {
            // En minuscules : A@x.fr et a@x.fr sont le même compte.
            email: body.email.toLowerCase(),
            password_hash: passwordHash,
            display_name: body.displayName,
        })
            // Le hash n'est pas dans RETURNING : il ne peut pas repartir vers le client.
            .returning("id", "email", "display_name", "role")
            .run(db));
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

/** Ce qu'il faut pour vérifier une connexion : jamais renvoyé au client. */
const credentialsRow = v.object({
    id: v.number(),
    password_hash: v.string(),
    role: v.enum(["user", "admin"]),
});

/**
 * Un hash qui ne correspond à aucun mot de passe, calculé une seule fois au premier login.
 * Il sert quand l'email est inconnu : on compare quand même un mot de passe,
 * pour que la réponse prenne le même temps qu'avec un vrai compte.
 */
let dummyHash: Promise<string> | undefined;

/**
 * POST /v1/auth/login : email + mot de passe → jeton signé (APP-11, § 3.1).
 * Compte inconnu et mauvais mot de passe donnent exactement la même 401 :
 * sinon, on pourrait deviner quels emails ont un compte.
 */
export async function login({ body, db }: Context<Record<string, string>, LoginBody>): Promise<HttpResponse> {
    // En minuscules, comme à l'inscription.
    const user = await from("users")
        .select("id", "password_hash", "role")
        .where("email", "=", body.email.toLowerCase())
        .first(db, credentialsRow);

    // bcrypt tourne dans les deux cas : un compte inconnu ne répond pas plus vite.
    dummyHash ??= hashPassword("compte-inexistant", config.auth.bcryptCost);
    const hash = user?.password_hash ?? (await dummyHash);
    const valid = await verifyPassword(body.password, hash);

    if (user === null || !valid) {
        throw new UnauthorizedError("Invalid credentials");
    }

    // Le jeton ne contient que l'id et le rôle, et expire après jwtTtlSeconds.
    const token = signToken({ sub: user.id, role: user.role }, config.auth.jwtSecret, config.auth.jwtTtlSeconds);
    return json({ token });
}
