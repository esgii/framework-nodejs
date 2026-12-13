import type { Context, HttpResponse } from "../types.ts";

/**
 * Exécute un contrôleur et vérifie qu'il renvoie bien une HttpResponse (500 sinon).
 * Utilisée par : validateAndRun (http/validate.ts).
 */
export async function runController(
    controller: (ctx: never) => unknown,
    ctx: Context,
): Promise<HttpResponse> {
    const call = controller as (ctx: Context) => unknown;
    const result = await call(ctx);
    if (!isHttpResponse(result)) {
        throw new Error("Controller must return an HttpResponse { status, headers, body }");
    }
    return result;
}

/** Utilisée par : runController (http/controller.ts). */
export function isHttpResponse(value: unknown): value is HttpResponse {
    return (
        typeof value === "object" &&
        value !== null &&
        "status" in value &&
        typeof value.status === "number" &&
        "headers" in value &&
        typeof value.headers === "object" &&
        value.headers !== null &&
        "body" in value
    );
}
