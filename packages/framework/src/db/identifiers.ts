
/**
 * Erreur levée pour un nom de table ou de colonne invalide dans le code (500).
 * Utilisée par : quoteIdent, defineTable (db/identifiers.ts).
 */
export class IdentifierError extends Error {
    override readonly name = "IdentifierError";
}

/**
 * Erreur levée quand le client demande une clé de tri inconnue (400).
 * Utilisée par : sortColumn (db/identifiers.ts), toErrorResponse (http/error-handler.ts).
 */
export class UnknownSortKeyError extends Error {
    override readonly name = "UnknownSortKeyError";
    readonly key: string;
    readonly allowed: readonly string[];

    constructor(key: string, allowed: readonly string[]) {
        super(`Unknown sort key "${key}"`);
        this.key = key;
        this.allowed = allowed;
    }
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const MAX_LENGTH = 63;

/**
 * Vérifie un nom de table ou de colonne puis l'entoure de guillemets (j.title → "j"."title").
 * Utilisée par : tout le Query Builder (db/conditions.ts, db/identifiers.ts, db/select.ts, db/write.ts).
 */
export function quoteIdent(name: string): string {
    return name
        .split(".")
        .map((part) => {
            if (!IDENTIFIER.test(part) || part.length > MAX_LENGTH) {
                throw new IdentifierError(`Invalid identifier "${name}"`);
            }
            return `"${part}"`;
        })
        .join(".");
}

export interface Table<C extends string> {
    readonly ref: string;
    column(name: C): string;
}

/**
 * Déclare une table et ses colonnes, vérifiées dès le démarrage.
 * Utilisée par : les tests (test/db/identifiers.test.ts).
 */
export function defineTable<const C extends string>(name: string, columns: readonly C[]): Table<C> {
    const ref = quoteIdent(name);
    columns.forEach(quoteIdent);
    const known = new Set<string>(columns);

    return {
        ref,
        column(column) {
            if (!known.has(column)) {
                throw new IdentifierError(`Unknown column "${column}" in table "${name}"`);
            }
            return `${ref}.${quoteIdent(column)}`;
        },
    };
}

export type SortMap = Readonly<Record<string, string>>;

/**
 * Traduit une clé de tri du client en colonne SQL, via une table de correspondance.
 * Utilisée par : SelectQuery.sortBy (db/select.ts).
 */
export function sortColumn(key: string, map: SortMap): string {
    const column = Object.hasOwn(map, key) ? map[key] : undefined;
    if (column === undefined) {
        throw new UnknownSortKeyError(key, Object.keys(map));
    }
    return quoteIdent(column);
}
