import type { FieldError, HttpError as HttpErrorContract, HttpResponse } from "../types.ts";

/**
 * Classe de base des erreurs que le framework transforme en réponse HTTP.
 * Utilisée par : toutes les erreurs de http/errors.ts, toErrorResponse (http/error-handler.ts), status (apps/api/src/controllers/status.ts).
 */
export class HttpError extends Error implements HttpErrorContract {
    readonly status: number;
    readonly code: string;
    readonly details: FieldError[];
    readonly headers: Record<string, string>;

    constructor(
        status: number,
        code: string,
        message: string,
        details: FieldError[] = [],
        headers: Record<string, string> = {},
    ) {
        super(message);
        this.name = new.target.name;
        this.status = status;
        this.code = code;
        this.details = details;
        this.headers = headers;
    }

    toResponse(): HttpResponse {
        return {
            status: this.status,
            headers: { "content-type": "application/json; charset=utf-8", ...this.headers },
            body: { error: { code: this.code, message: this.message, details: this.details } },
        };
    }
}

/** Utilisée par : le kernel, le routeur, la lecture du corps et du multipart (core/kernel.ts, router/resolve.ts, http/body.ts, http/multipart.ts, websocket/upgrade.ts), et les contrôleurs de l'API. */
export class BadRequestError extends HttpError {
    constructor(message = "Bad request", details: FieldError[] = []) {
        super(400, "BAD_REQUEST", message, details);
    }
}

/** Utilisée par : authenticate (middleware/auth.ts), requireRole (middleware/role.ts), et les contrôleurs de l'API. */
export class UnauthorizedError extends HttpError {
    constructor(message = "Authentication required") {
        super(401, "UNAUTHORIZED", message);
    }
}

/** Utilisée par : requireRole (middleware/role.ts), cors (middleware/cors.ts). */
export class ForbiddenError extends HttpError {
    constructor(message = "Access denied") {
        super(403, "FORBIDDEN", message);
    }
}

/** Utilisée par : serveFile (files/serve.ts), le résolveur (router/resolve.ts), et les contrôleurs de l'API. */
export class NotFoundError extends HttpError {
    constructor(message = "Resource not found") {
        super(404, "NOT_FOUND", message);
    }
}

/** Utilisée par : le résolveur (router/resolve.ts). */
export class MethodNotAllowedError extends HttpError {
    constructor(allow: string[], message = "Method not allowed") {
        super(405, "METHOD_NOT_ALLOWED", message, [], { allow: allow.join(", ") });
    }
}

/** Utilisée par : register (apps/api/src/controllers/auth.ts). */
export class ConflictError extends HttpError {
    constructor(message = "Conflict") {
        super(409, "CONFLICT", message);
    }
}

/** Utilisée par : saveUpload (files/storage.ts), readRaw (http/body.ts). */
export class PayloadTooLargeError extends HttpError {
    constructor(message = "Payload too large") {
        super(413, "PAYLOAD_TOO_LARGE", message);
    }
}

/** Utilisée par : saveUpload (files/storage.ts), readMultipart (http/multipart.ts). */
export class UnsupportedMediaTypeError extends HttpError {
    constructor(message = "Unsupported media type") {
        super(415, "UNSUPPORTED_MEDIA_TYPE", message);
    }
}

/** Utilisée par : validateAndRun (http/validate.ts), readQuery (apps/api/src/pagination.ts), et les contrôleurs de l'API. */
export class UnprocessableError extends HttpError {
    constructor(details: FieldError[], message = "Validation failed") {
        super(422, "VALIDATION_FAILED", message, details);
    }
}

/** Utilisée par : le middleware de createRateLimit (middleware/rate-limit.ts). */
export class TooManyRequestsError extends HttpError {
    constructor(retryAfter: number, message = "Too many requests") {
        super(429, "TOO_MANY_REQUESTS", message, [], { "retry-after": String(retryAfter) });
    }
}

/** Utilisée par : toErrorResponse (http/error-handler.ts). */
export class InternalError extends HttpError {
    constructor(message = "Internal server error") {
        super(500, "INTERNAL_ERROR", message);
    }
}
