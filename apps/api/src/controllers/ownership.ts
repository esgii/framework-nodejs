import { from, NotFoundError, v, type AuthUser, type DbHandle } from "@carnet/framework";

/** Un identifiant dans le chemin (/journeys/{journeyId}) : un entier positif, reçu en texte. */
const id = v.number({ int: true, positive: true, coerce: true });

/** L'identifiant lu dans le chemin, ou null s'il est illisible (« abc », « 0 », absent). */
export function parseId(value: string | undefined): number | null {
    const parsed = id.parse(value);
    return parsed.ok ? parsed.value : null;
}

/** Une ligne de journeys réduite à ce qu'il faut pour vérifier la propriété. */
const journeyOwner = v.object({ id: v.number(), author_id: v.number() });

/**
 * Le carnet `journeyId`, s'il appartient à `user` ; 404 sinon (§ 2.9 et § 3.2).
 *
 * Carnet inexistant, identifiant illisible (« abc ») ou carnet d'une autre personne :
 * la MÊME réponse, 404 « Journey not found ». Avec un 403 pour le carnet d'autrui,
 * un curieux pourrait tester les identifiants un par un et savoir lesquels existent.
 * (Question CLR-02 à confirmer avec le formateur : le sujet dit « accès refusé » au § 3.2,
 * mais aussi « 404 et non 403 » au § 2.9 ; les deux demandent de ne rien révéler.)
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
