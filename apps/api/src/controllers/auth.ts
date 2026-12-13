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

const userRow = v.object({
    id: v.number(),
    email: v.string(),
    display_name: v.string(),
    role: v.string(),
});

/** Utilisée par : la route POST /auth/register (routes.ts). */
export async function register({ body, db }: Context<Record<string, string>, RegisterBody>): Promise<HttpResponse> {
    const passwordHash = await hashPassword(body.password, config.auth.bcryptCost);

    let rows: Record<string, unknown>[];
    try {
        ({ rows } = await insert("users", {
            email: body.email.toLowerCase(),
            password_hash: passwordHash,
            display_name: body.displayName,
        })
            .returning("id", "email", "display_name", "role")
            .run(db));
    } catch (error: unknown) {
        if (isUniqueViolation(error)) {
            throw new ConflictError("Registration failed");
        }
        throw error;
    }

    const user = userRow.parse(rows[0]);
    if (!user.ok) {
        throw new Error("Unexpected row returned by INSERT INTO users");
    }

    return created({
        id: user.value.id,
        email: user.value.email,
        displayName: user.value.display_name,
        role: user.value.role,
    });
}

const credentialsRow = v.object({
    id: v.number(),
    password_hash: v.string(),
    role: v.enum(["user", "admin"]),
});

let dummyHash: Promise<string> | undefined;

/** Utilisée par : la route POST /auth/login (routes.ts). */
export async function login({ body, db }: Context<Record<string, string>, LoginBody>): Promise<HttpResponse> {
    const user = await from("users")
        .select("id", "password_hash", "role")
        .where("email", "=", body.email.toLowerCase())
        .first(db, credentialsRow);

    dummyHash ??= hashPassword("compte-inexistant", config.auth.bcryptCost);
    const hash = user?.password_hash ?? (await dummyHash);
    const valid = await verifyPassword(body.password, hash);

    if (user === null || !valid) {
        throw new UnauthorizedError("Invalid credentials");
    }

    const token = signToken({ sub: user.id, role: user.role }, config.auth.jwtSecret, config.auth.jwtTtlSeconds);
    return json({ token });
}
