import type { FieldError, Schema } from "../types.ts";
import { createValidator, fail, ok, prefixErrors, type Infer, type Validator } from "./schema.ts";

export type Shape = Record<string, Schema<unknown>>;

export type ObjectOutput<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

/**
 * Vrai pour un objet simple, ni null ni tableau.
 * Utilisée par : object (validation/object.ts).
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Crée un validateur d'objet qui ne garde que les clés déclarées et valide chacune avec son schéma.
 * Utilisée par : v.object (validation/index.ts).
 */
export function object<S extends Shape>(shape: S): Validator<ObjectOutput<S>> {
    return createValidator((input) => {
        if (!isRecord(input)) {
            return fail("", "type", "Expected an object");
        }
        const output: Record<string, unknown> = {};
        const errors: FieldError[] = [];
        for (const [key, schema] of Object.entries(shape)) {
            const result = schema.parse(Object.hasOwn(input, key) ? input[key] : undefined);
            if (result.ok) {
                output[key] = result.value;
            } else {
                errors.push(...prefixErrors(key, result.errors));
            }
        }
        if (errors.length > 0) {
            return { ok: false, errors };
        }
        return ok(output as ObjectOutput<S>);
    });
}
