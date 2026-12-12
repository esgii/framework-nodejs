import { createValidator, fail, ok, type Validator } from "./schema.ts";

export interface BooleanOptions {
    coerce?: boolean;
}

/**
 * Crée un validateur de booléen.
 * Utilisée par : v.boolean (validation/index.ts).
 */
export function boolean(options: BooleanOptions = {}): Validator<boolean> {
    return createValidator((input) => {
        if (typeof input === "boolean") {
            return ok(input);
        }
        if (options.coerce === true && (input === "true" || input === "false")) {
            return ok(input === "true");
        }
        return fail("", "type", "Expected a boolean");
    });
}

/**
 * Vrai si l'entrée fait partie des valeurs autorisées.
 * Utilisée par : enumOf (validation/primitives.ts).
 */
function isOneOf<T extends readonly string[]>(values: T, input: unknown): input is T[number] {
    return values.some((value) => value === input);
}

/**
 * Crée un validateur qui n'accepte qu'une valeur parmi une liste fixe.
 * Utilisée par : v.enum (validation/index.ts).
 */
export function enumOf<const T extends readonly string[]>(values: T): Validator<T[number]> {
    return createValidator((input) =>
        isOneOf(values, input) ? ok(input) : fail("", "enum", `Expected one of: ${values.join(", ")}`),
    );
}
