import { HttpError, json, ping, type Context, type HttpResponse } from "@carnet/framework";

/**
 * APP-43 : la route d'état (§ 3.4), appelée par le HEALTHCHECK Docker (§ 2.12).
 * L'API n'est « en bonne santé » que si elle répond ET si la base répond (SELECT 1).
 * Base injoignable : 503, au format d'erreur unique ; wget échoue et Docker marque le conteneur malade.
 */
export async function status({ db }: Context): Promise<HttpResponse> {
    try {
        await ping(db);
    } catch {
        // Le message du pilote PostgreSQL (adresse, utilisateur…) n'est jamais montré au client (§ 2.9).
        throw new HttpError(503, "SERVICE_UNAVAILABLE", "Database unavailable");
    }
    return json({ status: "ok" });
}
