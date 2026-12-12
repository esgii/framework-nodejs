import {
  bind,
  compare,
  inList,
  isNull,
  QueryError,
  render,
  search,
  type Condition,
  type Join,
  type Operator,
  type SqlParam,
  type SqlQuery,
  type SqlValue,
} from "./conditions.ts";
import { connectionOf, type Connection } from "./handle.ts";
import { decodeRow, type Decoder } from "./decode.ts";
import { quoteIdent, sortColumn, type SortMap } from "./identifiers.ts";

export { QueryError };
export type { Operator, SqlParam, SqlQuery, SqlValue };

export type Direction = "asc" | "desc";

const DIRECTIONS: ReadonlySet<string> = new Set(["asc", "desc"]);

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly size: number;
  readonly offset: number;
}

export type Column = string | readonly [column: string, alias: string];

type JoinKind = "INNER" | "LEFT" | "RIGHT" | "FULL";

interface State {
  readonly table: string;
  readonly columns: readonly string[];
  readonly joins: readonly string[];
  readonly conditions: readonly Condition[];
  readonly groups: readonly string[];
  readonly orders: readonly string[];
  readonly limit: number | undefined;
  readonly offset: number | undefined;
}

/**
 * Requête SELECT en construction, immuable : chaque méthode renvoie une nouvelle requête.
 * Utilisée par : from, empty (db/select.ts).
 */
export class SelectQuery {
  readonly #state: State;

  constructor(state: State) {
    this.#state = state;
  }

  select(...columns: Column[]): SelectQuery {
    const quoted = columns.map((column) =>
      typeof column === "string"
        ? quoteIdent(column)
        : `${quoteIdent(column[0])} AS ${quoteIdent(column[1])}`,
    );
    return this.#with({ columns: [...this.#state.columns, ...quoted] });
  }

  join(
    table: string,
    alias: string,
    leftColumn: string,
    rightColumn: string,
  ): SelectQuery {
    return this.#join("INNER", table, alias, leftColumn, rightColumn);
  }

  leftJoin(
    table: string,
    alias: string,
    leftColumn: string,
    rightColumn: string,
  ): SelectQuery {
    return this.#join("LEFT", table, alias, leftColumn, rightColumn);
  }

  rightJoin(
    table: string,
    alias: string,
    leftColumn: string,
    rightColumn: string,
  ): SelectQuery {
    return this.#join("RIGHT", table, alias, leftColumn, rightColumn);
  }

  fullJoin(
    table: string,
    alias: string,
    leftColumn: string,
    rightColumn: string,
  ): SelectQuery {
    return this.#join("FULL", table, alias, leftColumn, rightColumn);
  }

  where(column: string, operator: Operator, value: SqlValue): SelectQuery {
    return this.#add(compare("AND", column, operator, value));
  }

  orWhere(column: string, operator: Operator, value: SqlValue): SelectQuery {
    return this.#add(compare("OR", column, operator, value));
  }

  whereIn(column: string, values: readonly SqlValue[]): SelectQuery {
    return this.#add(inList(column, values));
  }

  whereNull(column: string): SelectQuery {
    return this.#add(isNull(column, false));
  }

  whereNotNull(column: string): SelectQuery {
    return this.#add(isNull(column, true));
  }

  whereSearch(columns: readonly string[], text: string): SelectQuery {
    return this.#add(search(columns, text));
  }

  whereGroup(build: (group: SelectQuery) => SelectQuery): SelectQuery {
    return this.#add(this.#group("AND", build));
  }

  orWhereGroup(build: (group: SelectQuery) => SelectQuery): SelectQuery {
    return this.#add(this.#group("OR", build));
  }

  count(column = "*", alias = "count"): SelectQuery {
    const counted = column === "*" ? "*" : quoteIdent(column);
    return this.#with({
      columns: [
        ...this.#state.columns,
        `COUNT(${counted})::int AS ${quoteIdent(alias)}`,
      ],
    });
  }
  countDistinct(column: string, alias: string): SelectQuery {
    return this.#with({
      columns: [
        ...this.#state.columns,
        `COUNT(DISTINCT ${quoteIdent(column)})::int AS ${quoteIdent(alias)}`,
      ],
    });
  }

  groupBy(...columns: string[]): SelectQuery {
    return this.#with({
      groups: [...this.#state.groups, ...columns.map(quoteIdent)],
    });
  }

  orderBy(column: string, direction: Direction = "asc"): SelectQuery {
    return this.#order(quoteIdent(column), direction);
  }

  sortBy(key: string, map: SortMap, direction: Direction = "asc"): SelectQuery {
    return this.#order(sortColumn(key, map), direction);
  }

  limit(count: number): SelectQuery {
    return this.#with({ limit: integer(count, "limit", 0) });
  }

  offset(count: number): SelectQuery {
    return this.#with({ offset: integer(count, "offset", 0) });
  }

  toSQL(): SqlQuery {
    const columns =
      this.#state.columns.length > 0 ? this.#state.columns.join(", ") : "*";
    return this.#sql(columns, true);
  }

  async all<T>(db: Connection, decode: Decoder<T>): Promise<T[]> {
    const { text, values } = this.toSQL();
    const { rows } = await connectionOf(db).query(text, [...values]);
    return rows.map((row: unknown, index) => decodeRow(decode, row, index));
  }

  async first<T>(db: Connection, decode: Decoder<T>): Promise<T | null> {
    const [row] = await this.limit(1).all(db, decode);
    return row ?? null;
  }

  async paginate<T>(
    db: Connection,
    { size, offset }: { size: number; offset: number },
    decode: Decoder<T>,
  ): Promise<Page<T>> {
    const page = this.limit(integer(size, "size", 1))
      .offset(offset)
      .toSQL();
    const count = this.#countSQL();
    const connection = connectionOf(db);
    const [rows, counted] = await Promise.all([
      connection.query(page.text, [...page.values]),
      connection.query(count.text, [...count.values]),
    ]);
    return {
      items: rows.rows.map((row: unknown, index) => decodeRow(decode, row, index)),
      total: Number(counted.rows[0]?.["total"] ?? 0),
      size,
      offset,
    };
  }

/**
 * Écrit le SQL de la requête ; sans pagination, il sert au comptage du total.
 * Utilisée par : SelectQuery.toSQL, SelectQuery.#countSQL (db/select.ts).
 */
  #sql(columns: string, paged: boolean): SqlQuery {
    const values: SqlParam[] = [];
    const { table, joins, conditions, groups, orders, limit, offset } =
      this.#state;
    const where = render(conditions, values);
    let text = `SELECT ${columns} FROM ${table}${joins.map((join) => ` ${join}`).join("")}`;
    if (where !== "") text += ` WHERE ${where}`;
    if (groups.length > 0) text += ` GROUP BY ${groups.join(", ")}`;
    if (paged && orders.length > 0) text += ` ORDER BY ${orders.join(", ")}`;
    if (paged && limit !== undefined) text += ` LIMIT ${bind(limit, values)}`;
    if (paged && offset !== undefined)
      text += ` OFFSET ${bind(offset, values)}`;
    return { text, values };
  }

/**
 * Écrit la requête du total, en passant par une sous-requête quand il y a un GROUP BY.
 * Utilisée par : SelectQuery.paginate (db/select.ts).
 */
  #countSQL(): SqlQuery {
    if (this.#state.groups.length === 0)
      return this.#sql('COUNT(*) AS "total"', false);
    const inner = this.#sql("1", false);
    return {
      text: `SELECT COUNT(*) AS "total" FROM (${inner.text}) AS "grouped"`,
      values: inner.values,
    };
  }

/**
 * Ajoute un tri, en refusant tout sens autre que asc ou desc.
 * Utilisée par : SelectQuery.orderBy, SelectQuery.sortBy (db/select.ts).
 */
  #order(column: string, direction: Direction): SelectQuery {
    if (!DIRECTIONS.has(direction)) {
      throw new QueryError(`Sort direction not allowed: "${direction}"`);
    }
    return this.#with({
      orders: [...this.#state.orders, `${column} ${direction.toUpperCase()}`],
    });
  }

/**
 * Ajoute une jointure entre deux colonnes.
 * Utilisée par : SelectQuery.join, leftJoin, rightJoin, fullJoin (db/select.ts).
 */
  #join(
    kind: JoinKind,
    table: string,
    alias: string,
    leftColumn: string,
    rightColumn: string,
  ): SelectQuery {
    const sql = `${kind} JOIN ${quoteIdent(table)} AS ${quoteIdent(alias)} ON ${quoteIdent(leftColumn)} = ${quoteIdent(rightColumn)}`;
    return this.#with({ joins: [...this.#state.joins, sql] });
  }

/** Utilisée par : SelectQuery.where, orWhere, whereIn, whereNull, whereNotNull, whereSearch, whereGroup, orWhereGroup (db/select.ts). */
  #add(condition: Condition): SelectQuery {
    return this.#with({ conditions: [...this.#state.conditions, condition] });
  }

/**
 * Construit un groupe de conditions entre parenthèses à partir d'une requête vide.
 * Utilisée par : SelectQuery.whereGroup, SelectQuery.orWhereGroup (db/select.ts).
 */
  #group(join: Join, build: (group: SelectQuery) => SelectQuery): Condition {
    const inner = build(empty(""));
    return { join, kind: "group", conditions: inner.#state.conditions };
  }

/**
 * Renvoie une copie de la requête avec ce changement.
 * Utilisée par : toutes les méthodes de construction de SelectQuery (db/select.ts).
 */
  #with(change: Partial<State>): SelectQuery {
    return new SelectQuery({ ...this.#state, ...change });
  }
}

/**
 * Point de départ d'une requête SELECT : from("journeys", "j").
 * Utilisée par : les requêtes de l'API (apps/api/src/queries/journeys.ts, comments/queries.ts, controllers/*).
 */
export function from(table: string, alias?: string): SelectQuery {
  const quoted =
    alias === undefined
      ? quoteIdent(table)
      : `${quoteIdent(table)} AS ${quoteIdent(alias)}`;
  return empty(quoted);
}

/**
 * Crée une requête SELECT vide sur une table.
 * Utilisée par : from, SelectQuery.#group (db/select.ts).
 */
function empty(table: string): SelectQuery {
  return new SelectQuery({
    table,
    columns: [],
    joins: [],
    conditions: [],
    groups: [],
    orders: [],
    limit: undefined,
    offset: undefined,
  });
}

/**
 * Vérifie qu'un nombre est un entier au moins égal à un minimum (pour LIMIT et OFFSET).
 * Utilisée par : SelectQuery.limit, SelectQuery.offset, SelectQuery.paginate (db/select.ts).
 */
function integer(value: number, name: string, min: number): number {
  if (!Number.isInteger(value) || value < min) {
    throw new QueryError(`${name} must be an integer >= ${min}`);
  }
  return value;
}
