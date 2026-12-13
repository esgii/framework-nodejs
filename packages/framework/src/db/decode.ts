
export type Decoder<T> =
    | ((row: unknown) => T)
    | {
    parse(input: unknown): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly unknown[] };
};

/**
 * Erreur levée quand une ligne de la base ne correspond pas au décodeur : un bug, donc une 500.
 * Utilisée par : decodeRow (db/decode.ts).
 */
export class RowDecodeError extends Error {
    override readonly name = "RowDecodeError";
    readonly index: number;
    readonly errors: readonly unknown[];

    constructor(index: number, errors: readonly unknown[]) {
        super(`Row ${index} does not match the expected shape`);
        this.index = index;
        this.errors = errors;
    }
}

/**
 * Transforme une ligne de la base en objet typé, avec une fonction ou un schéma du validateur.
 * Utilisée par : SelectQuery.all, SelectQuery.paginate (db/select.ts).
 */
export function decodeRow<T>(decode: Decoder<T>, row: unknown, index: number): T {
    if (typeof decode === "function") {
        return decode(row);
    }
    const result = decode.parse(row);
    if (!result.ok) {
        throw new RowDecodeError(index, result.errors);
    }
    return result.value;
}
