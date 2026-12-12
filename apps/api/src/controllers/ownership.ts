import { from, NotFoundError, v, type AuthUser, type DbHandle } from "@carnet/framework";

const id = v.number({ int: true, positive: true, coerce: true });

/**
 * Lit un identifiant du chemin comme un entier positif, ou null s'il est illisible.
 * Utilisée par : findOwnedJourney (controllers/ownership.ts), deleteComment (comments/controllers.ts), canJoinJourney (controllers/live.ts), showAvatar (controllers/users.ts), moveStep (controllers/steps.ts).
 */
export function parseId(value: string | undefined): number | null {
    const parsed = id.parse(value);
    return parsed.ok ? parsed.value : null;
}

const journeyOwner = v.object({ id: v.number(), author_id: v.number() });

/**
 * Renvoie l'id du carnet s'il appartient à l'utilisateur, sinon 404 (même réponse s'il n'existe pas).
 * Utilisée par : createStep, moveStep (controllers/steps.ts), updateJourney, deleteJourney (controllers/journeys.ts).
 */
export async function findOwnedJourney(db: DbHandle, journeyId: string | undefined, user: AuthUser): Promise<number> {
    const parsed = parseId(journeyId);
    const journey = parsed === null
        ? null
        : await from("journeys").select("id", "author_id").where("id", "=", parsed).first(db, journeyOwner);
    if (journey === null || journey.author_id !== Number(user.id)) {
        throw new NotFoundError("Journey not found");
    }
    return journey.id;
}
