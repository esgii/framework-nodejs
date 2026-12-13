import type { FieldError, ParseResult, Schema } from "../types.ts";

export interface Validator<T> extends Schema<T> {
    optional(): Validator<T | undefined>;
    nullable(): Validator<T | null>;
    default(value: T): Validator<T>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

/**
 * Construit un résultat de validation réussi.
 * Utilisée par : tous les validateurs (validation/*.ts).
 */
export function ok<T>(value: T): ParseResult<T> {
    return { ok: true, value };
}

/**
 * Construit un résultat de validation en échec, avec une erreur de champ.
 * Utilisée par : tous les validateurs (validation/*.ts).
 */
export function fail(field: string, code: string, message: string): ParseResult<never> {
    return { ok: false, errors: [{ field, code, message }] };
}

/**
 * Ajoute à une fonction parse les modificateurs optional(), nullable() et default().
 * Utilisée par : createValidator, et build elle-même pour chaque modificateur (validation/schema.ts).
 */
function build<T>(parse: (input: unknown) => ParseResult<T>): Validator<T> {
    return {
        parse,
        optional: () => build<T | undefined>((input) => (input === undefined ? ok(undefined) : parse(input))),
        nullable: () => build<T | null>((input) => (input === null ? ok(null) : parse(input))),
        default: (value) => build<T>((input) => (input === undefined ? ok(value) : parse(input))),
    };
}

/**
 * Transforme une fonction de vérification en validateur complet, qui refuse une valeur absente (« required »).
 * Utilisée par : tous les validateurs (validation/*.ts), et les validateurs date et day (apps/api/src/queries/journeys.ts).
 */
export function createValidator<T>(check: (input: unknown) => ParseResult<T>): Validator<T> {
    return build((input) => (input === undefined ? fail("", "required", "This field is required") : check(input)));
}

/**
 * Ajoute la position d'un enfant (clé ou [index]) devant le champ de chacune de ses erreurs.
 * Utilisée par : array (validation/array.ts), object (validation/object.ts).
 */
export function prefixErrors(segment: string, errors: FieldError[]): FieldError[] {
    return errors.map((error) => ({ ...error, field: joinPath(segment, error.field) }));
}

/**
 * Assemble deux morceaux de chemin d'erreur ("steps" + "[2].title" → "steps[2].title").
 * Utilisée par : prefixErrors (validation/schema.ts).
 */
function joinPath(parent: string, child: string): string {
    if (child === "") {
        return parent;
    }
    if (child.startsWith("[")) {
        return `${parent}${child}`;
    }
    return `${parent}.${child}`;
}
