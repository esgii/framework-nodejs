import type { FieldError, Schema } from "../types.ts";
import { createValidator, fail, ok, prefixErrors, type Validator } from "./schema.ts";

export interface ArrayOptions {
    min?: number;
    max?: number;
}

/**
 * Crée un validateur de tableau : vérifie sa taille, puis chaque élément avec le schéma donné.
 * Utilisée par : v.array (validation/index.ts).
 */
export function array<T>(item: Schema<T>, options: ArrayOptions = {}): Validator<T[]> {
    return createValidator((input) => {
        if (!Array.isArray(input)) {
            return fail("", "type", "Expected an array");
        }
        const items: readonly unknown[] = input;
        const errors: FieldError[] = [];
        if (options.min !== undefined && items.length < options.min) {
            errors.push({ field: "", code: "min", message: `Must contain at least ${options.min} items` });
        }
        if (options.max !== undefined && items.length > options.max) {
            errors.push({ field: "", code: "max", message: `Must contain at most ${options.max} items` });
        }
        const output: T[] = [];
        for (const [index, value] of items.entries()) {
            const result = item.parse(value);
            if (result.ok) {
                output.push(result.value);
            } else {
                errors.push(...prefixErrors(`[${index}]`, result.errors));
            }
        }
        return errors.length > 0 ? { ok: false, errors } : ok(output);
    });
}
