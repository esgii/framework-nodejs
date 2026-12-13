import { createValidator, fail, ok, type Validator } from "./schema.ts";

export interface NumberOptions {
    int?: boolean;
    min?: number;
    max?: number;
    positive?: boolean;
    negative?: boolean;
    coerce?: boolean;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * Lit un nombre depuis l'entrée (texte converti si coerce), ou undefined.
 * Utilisée par : number (validation/number.ts).
 */
function toNumber(input: unknown, coerce: boolean): number | undefined {
    if (typeof input === "number") {
        return input;
    }
    if (coerce && typeof input === "string" && NUMERIC.test(input)) {
        return Number(input);
    }
    return undefined;
}

/**
 * Crée un validateur de nombre : fini, entier si demandé, bornes et signe.
 * Utilisée par : v.number (validation/index.ts).
 */
export function number(options: NumberOptions = {}): Validator<number> {
    return createValidator((input) => {
        const value = toNumber(input, options.coerce === true);
        if (value === undefined || !Number.isFinite(value)) {
            return fail("", "type", "Expected a number");
        }
        if (options.int === true && !Number.isInteger(value)) {
            return fail("", "int", "Expected a whole number");
        }
        if (options.min !== undefined && value < options.min) {
            return fail("", "min", `Must be at least ${options.min}`);
        }
        if (options.max !== undefined && value > options.max) {
            return fail("", "max", `Must be at most ${options.max}`);
        }
        if (options.positive === true && value <= 0) {
            return fail("", "positive", "Must be positive");
        }
        if (options.negative === true && value >= 0) {
            return fail("", "negative", "Must be negative");
        }
        return ok(value);
    });
}
