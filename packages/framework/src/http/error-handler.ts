import { UnknownSortKeyError } from "../db/identifiers.ts";
import type { HttpResponse } from "../types.ts";
import { BadRequestError, HttpError, InternalError } from "./errors.ts";

export type Environment = "production" | "development";

export type ErrorLogger = (entry: Record<string, unknown>) => void;

/**
 * Transforme n'importe quelle erreur en réponse au format d'erreur unique, sans détails internes en production.
 * Utilisée par : onError de createKernel (core/kernel.ts).
 */
export function toErrorResponse(thrown: unknown, env: Environment, log: ErrorLogger): HttpResponse {
    if (thrown instanceof UnknownSortKeyError) {
        const message = `Allowed values: ${thrown.allowed.join(", ")}`;
        return toErrorResponse(
            new BadRequestError(thrown.message, [{ field: "sort", code: "unknown_sort", message }]),
            env,
            log,
        );
    }

    if (thrown instanceof HttpError) {
        log({ status: thrown.status, code: thrown.code, message: thrown.message });
        return thrown.toResponse();
    }

    const debug =
        thrown instanceof Error
            ? { name: thrown.name, message: thrown.message, stack: thrown.stack }
            : { name: "NonError", message: String(thrown) };
    log({ status: 500, ...debug });

    const internal = new InternalError();
    const error = { code: internal.code, message: internal.message, details: internal.details };
    return {
        ...internal.toResponse(),
        body: env === "development" ? { error: { ...error, debug } } : { error },
    };
}
