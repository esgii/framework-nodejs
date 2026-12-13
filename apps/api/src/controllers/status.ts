import { HttpError, json, ping, type Context, type HttpResponse } from "@carnet/framework";

/**
 * Vérifie que l'API et la base répondent : 200 { status: "ok" }, sinon 503.
 * Utilisée par : la route GET /status (routes.ts), appelée par le HEALTHCHECK Docker.
 */
export async function status({ db }: Context): Promise<HttpResponse> {
    try {
        await ping(db);
    } catch {
        throw new HttpError(503, "SERVICE_UNAVAILABLE", "Database unavailable");
    }
    return json({ status: "ok" });
}
