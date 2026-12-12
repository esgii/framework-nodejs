import { createValidator, fail, ok, type Validator } from "./schema.ts";

export interface StringOptions {
    min?: number;
    max?: number;
    regex?: RegExp;
    trim?: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Crée un validateur de chaîne : trim, longueur et motif.
 * Utilisée par : email (validation/string.ts), v.string (validation/index.ts).
 */
export function string(options: StringOptions = {}): Validator<string> {
    return createValidator((input) => {
        if (typeof input !== "string") {
            return fail("", "type", "Expected a string");
        }
        const value = options.trim === true ? input.trim() : input;
        const length = [...value].length;
        if (options.min !== undefined && length < options.min) {
            return fail("", "min", `Must be at least ${options.min} characters`);
        }
        if (options.max !== undefined && length > options.max) {
            return fail("", "max", `Must be at most ${options.max} characters`);
        }
        if (options.regex !== undefined && value.search(options.regex) === -1) {
            return fail("", "regex", "Invalid format");
        }
        return ok(value);
    });
}

/**
 * Crée un validateur d'email : trimé, vérifié avec un motif simple, mis en minuscules.
 * Utilisée par : v.email (validation/index.ts).
 */
export function email(): Validator<string> {
    const base = string({ trim: true, max: 254 });
    return createValidator((input) => {
        const result = base.parse(input);
        if (!result.ok) {
            return result;
        }
        if (!EMAIL.test(result.value)) {
            return fail("", "email", "Must be a valid email address");
        }
        return ok(result.value.toLowerCase());
    });
}
