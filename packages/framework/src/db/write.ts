import {
    bind,
    compare,
    inList,
    isNull,
    QueryError,
    render,
    type Condition,
    type Operator,
    type SqlParam,
    type SqlQuery,
    type SqlValue,
} from "./conditions.ts";
import type { QueryResult } from "./connection.ts";
import { connectionOf, type Connection } from "./handle.ts";
import { quoteIdent } from "./identifiers.ts";

export type Row = Readonly<Record<string, SqlParam>>;

/**
 * Écrit la clause RETURNING, ou rien s'il n'y a aucune colonne à renvoyer.
 * Utilisée par : InsertQuery.toSQL, FilteredQuery.tail (db/write.ts).
 */
function returningSQL(columns: readonly string[]): string {
    return columns.length === 0 ? "" : ` RETURNING ${columns.join(", ")}`;
}

/**
 * Requête INSERT en construction : une ou plusieurs lignes avec les mêmes colonnes.
 * Utilisée par : insert (db/write.ts).
 */
export class InsertQuery {
    readonly #table: string;
    readonly #rows: readonly Row[];
    readonly #returning: readonly string[];

    constructor(table: string, rows: readonly Row[], returning: readonly string[]) {
        this.#table = table;
        this.#rows = rows;
        this.#returning = returning;
    }

    returning(...columns: string[]): InsertQuery {
        return new InsertQuery(this.#table, this.#rows, [...this.#returning, ...columns.map(quoteIdent)]);
    }

    toSQL(): SqlQuery {
        const [first] = this.#rows;
        if (first === undefined) {
            throw new QueryError("INSERT needs at least one row");
        }
        const columns = Object.keys(first);
        if (columns.length === 0) {
            throw new QueryError("INSERT needs at least one column");
        }
        const values: SqlParam[] = [];
        const tuples = this.#rows.map((row) => {
            const keys = Object.keys(row);
            if (keys.length !== columns.length || !columns.every((column) => Object.hasOwn(row, column))) {
                throw new QueryError("Every inserted row must have the same columns");
            }
            return `(${columns.map((column) => bind(row[column] ?? null, values)).join(", ")})`;
        });
        const text = `INSERT INTO ${this.#table} (${columns.map(quoteIdent).join(", ")}) VALUES ${tuples.join(", ")}${returningSQL(this.#returning)}`;
        return { text, values };
    }

    run(db: Connection): Promise<QueryResult> {
        const { text, values } = this.toSQL();
        return connectionOf(db).query(text, [...values]);
    }
}

interface FilterState {
    readonly table: string;
    readonly conditions: readonly Condition[];
    readonly everyRow: boolean;
    readonly returning: readonly string[];
}

/**
 * Base commune d'UPDATE et DELETE, qui refuse de toucher toutes les lignes sans .all().
 * Utilisée par : UpdateQuery, DeleteQuery (db/write.ts).
 */
abstract class FilteredQuery<Self> {
    protected readonly state: FilterState;

    constructor(state: FilterState) {
        this.state = state;
    }

    protected abstract copy(change: Partial<FilterState>): Self;

    where(column: string, operator: Operator, value: SqlValue): Self {
        return this.#add(compare("AND", column, operator, value));
    }

    orWhere(column: string, operator: Operator, value: SqlValue): Self {
        return this.#add(compare("OR", column, operator, value));
    }

    whereIn(column: string, values: readonly SqlValue[]): Self {
        return this.#add(inList(column, values));
    }

    whereNull(column: string): Self {
        return this.#add(isNull(column, false));
    }

    whereNotNull(column: string): Self {
        return this.#add(isNull(column, true));
    }

    all(): Self {
        return this.copy({ everyRow: true });
    }

    returning(...columns: string[]): Self {
        return this.copy({ returning: [...this.state.returning, ...columns.map(quoteIdent)] });
    }

    run(db: Connection): Promise<QueryResult> {
        const { text, values } = this.toSQL();
        return connectionOf(db).query(text, [...values]);
    }

    abstract toSQL(): SqlQuery;

/**
 * Écrit le WHERE et le RETURNING, ou lève une erreur s'il n'y a ni where ni .all().
 * Utilisée par : UpdateQuery.toSQL, DeleteQuery.toSQL (db/write.ts).
 */
    protected tail(statement: string, values: SqlParam[]): string {
        const where = render(this.state.conditions, values);
        if (where === "" && !this.state.everyRow) {
            throw new QueryError(`${statement} without WHERE: call .all() to affect every row`);
        }
        return `${where === "" ? "" : ` WHERE ${where}`}${returningSQL(this.state.returning)}`;
    }

    #add(condition: Condition): Self {
        return this.copy({ conditions: [...this.state.conditions, condition] });
    }
}

/** Utilisée par : update (db/write.ts). */
export class UpdateQuery extends FilteredQuery<UpdateQuery> {
    readonly #changes: Row;

    constructor(state: FilterState, changes: Row) {
        super(state);
        this.#changes = changes;
    }

    set(changes: Row): UpdateQuery {
        return new UpdateQuery(this.state, { ...this.#changes, ...changes });
    }

    toSQL(): SqlQuery {
        const columns = Object.keys(this.#changes);
        if (columns.length === 0) {
            throw new QueryError("UPDATE needs at least one column in set()");
        }
        const values: SqlParam[] = [];
        const assignments = columns.map((column) => `${quoteIdent(column)} = ${bind(this.#changes[column] ?? null, values)}`);
        const text = `UPDATE ${this.state.table} SET ${assignments.join(", ")}${this.tail("UPDATE", values)}`;
        return { text, values };
    }

    protected copy(change: Partial<FilterState>): UpdateQuery {
        return new UpdateQuery({ ...this.state, ...change }, this.#changes);
    }
}

/** Utilisée par : deleteFrom (db/write.ts). */
export class DeleteQuery extends FilteredQuery<DeleteQuery> {
    toSQL(): SqlQuery {
        const values: SqlParam[] = [];
        const text = `DELETE FROM ${this.state.table}${this.tail("DELETE", values)}`;
        return { text, values };
    }

    protected copy(change: Partial<FilterState>): DeleteQuery {
        return new DeleteQuery({ ...this.state, ...change });
    }
}

/** Utilisée par : insertComment (apps/api/src/queries/comments.ts), register (apps/api/src/controllers/auth.ts), createJourney (apps/api/src/controllers/journeys.ts), createStep (apps/api/src/controllers/steps.ts). */
export function insert(table: string, rows: Row | readonly Row[]): InsertQuery {
    const list: readonly Row[] = Array.isArray(rows) ? rows : [rows];
    return new InsertQuery(quoteIdent(table), list, []);
}

/** Utilisée par : softDeleteComment (apps/api/src/queries/comments.ts), updateJourney (apps/api/src/controllers/journeys.ts), renumberSteps (apps/api/src/controllers/steps.ts), updateProfile, uploadAvatar (apps/api/src/controllers/users.ts). */
export function update(table: string): UpdateQuery {
    return new UpdateQuery({ table: quoteIdent(table), conditions: [], everyRow: false, returning: [] }, {});
}

/** Utilisée par : deleteJourney (apps/api/src/controllers/journeys.ts). */
export function deleteFrom(table: string): DeleteQuery {
    return new DeleteQuery({ table: quoteIdent(table), conditions: [], everyRow: false, returning: [] });
}
