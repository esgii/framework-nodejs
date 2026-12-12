import type { Readable } from "node:stream";
import type { HttpResponse } from "../types.ts";

/** Utilisée par : created (http/response.ts), et les contrôleurs de l'API (apps/api/src/controllers/*, controllers/comments.ts, metrics.ts). */
export function json(body: unknown, status = 200): HttpResponse {
    return { status, headers: { "content-type": "application/json; charset=utf-8" }, body };
}

/** Utilisée par : createComment (apps/api/src/controllers/comments.ts), register (apps/api/src/controllers/auth.ts), createJourney (apps/api/src/controllers/journeys.ts), createStep (apps/api/src/controllers/steps.ts). */
export function created(body: unknown, location?: string): HttpResponse {
    const response = json(body, 201);
    if (location !== undefined) {
        response.headers["location"] = location;
    }
    return response;
}

/** Utilisée par : deleteComment (apps/api/src/controllers/comments.ts), deleteJourney (apps/api/src/controllers/journeys.ts). */
export function noContent(): HttpResponse {
    return { status: 204, headers: {}, body: null };
}

/** Utilisée par : les tests (test/http/response.test.ts). */
export function text(content: string, status = 200): HttpResponse {
    return { status, headers: { "content-type": "text/plain; charset=utf-8" }, body: content };
}

/** Utilisée par : les tests (test/http/response.test.ts). */
export function html(content: string, status = 200): HttpResponse {
    return { status, headers: { "content-type": "text/html; charset=utf-8" }, body: content };
}

/** Utilisée par : serveFile (files/serve.ts). */
export function stream(readable: Readable, contentType: string): HttpResponse {
    return { status: 200, headers: { "content-type": contentType }, body: readable };
}
