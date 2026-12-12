import { quoteIdent } from "./identifiers.ts";

/**
 * Erreur levée par une requête mal construite dans le code (opérateur inconnu, UPDATE sans WHERE…) : un bug, donc une 500.
 * Utilisée par : le Query Builder (db/conditions.ts, db/select.ts, db/write.ts) et db/connection.ts, db/handle.ts.
 */
export class QueryError extends Error {
  override readonly name = "QueryError";
}

export type SqlValue = string | number | bigint | boolean | Date;

export type SqlParam = SqlValue | null;

export interface SqlQuery {
  readonly text: string;
  readonly values: readonly SqlParam[];
}

export type Operator = "=" | "<>" | "<" | "<=" | ">" | ">=" | "like" | "ilike";

const OPERATORS: ReadonlySet<string> = new Set([
  "=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "like",
  "ilike",
]);

export type Join = "AND" | "OR";

export type Condition =
  | {
      readonly join: Join;
      readonly kind: "compare";
      readonly column: string;
      readonly operator: Operator;
      readonly value: SqlValue;
    }
  | {
      readonly join: Join;
      readonly kind: "in";
      readonly column: string;
      readonly values: readonly SqlValue[];
    }
  | {
      readonly join: Join;
      readonly kind: "null";
      readonly column: string;
      readonly not: boolean;
    }
  | {
      readonly join: Join;
      readonly kind: "group";
      readonly conditions: readonly Condition[];
    }
  | {
      readonly join: Join;
      readonly kind: "search";
      readonly columns: readonly string[];
      readonly text: string;
    };

/**
 * Construit une condition « colonne opérateur valeur », en refusant tout opérateur hors de la liste blanche.
 * Utilisée par : SelectQuery.where, SelectQuery.orWhere (db/select.ts), FilteredQuery.where, FilteredQuery.orWhere (db/write.ts).
 */
export function compare(
  join: Join,
  column: string,
  operator: Operator,
  value: SqlValue,
): Condition {
  if (!OPERATORS.has(operator)) {
    throw new QueryError(`Operator not allowed: "${operator}"`);
  }
  return { join, kind: "compare", column: quoteIdent(column), operator, value };
}

/**
 * Construit une condition « colonne IN (…) ».
 * Utilisée par : SelectQuery.whereIn (db/select.ts), FilteredQuery.whereIn (db/write.ts).
 */
export function inList(column: string, values: readonly SqlValue[]): Condition {
  return { join: "AND", kind: "in", column: quoteIdent(column), values };
}

/**
 * Construit une condition « colonne IS NULL » ou « IS NOT NULL ».
 * Utilisée par : SelectQuery.whereNull, SelectQuery.whereNotNull (db/select.ts), FilteredQuery.whereNull, FilteredQuery.whereNotNull (db/write.ts).
 */
export function isNull(column: string, not: boolean): Condition {
  return { join: "AND", kind: "null", column: quoteIdent(column), not };
}

const SEARCH_LANGUAGE = "'french'";

/**
 * Construit une condition de recherche plein texte sur une ou plusieurs colonnes.
 * Utilisée par : SelectQuery.whereSearch (db/select.ts).
 */
export function search(columns: readonly string[], text: string): Condition {
  if (columns.length === 0) {
    throw new QueryError("Full-text search needs at least one column");
  }
  return {
    join: "AND",
    kind: "search",
    columns: columns.map(quoteIdent),
    text,
  };
}

/**
 * Ajoute une valeur à la liste des paramètres et renvoie son repère $n.
 * Utilisée par : renderOne (db/conditions.ts), SelectQuery.#sql (db/select.ts), InsertQuery.toSQL, UpdateQuery.toSQL (db/write.ts).
 */
export function bind(value: SqlParam, values: SqlParam[]): string {
  values.push(value);
  return `$${values.length}`;
}

/**
 * Écrit une liste de conditions en SQL, avec les valeurs en paramètres liés.
 * Utilisée par : renderOne (db/conditions.ts), SelectQuery.#sql (db/select.ts), FilteredQuery.tail (db/write.ts).
 */
export function render(
  conditions: readonly Condition[],
  values: SqlParam[],
): string {
  const parts: string[] = [];
  for (const condition of conditions) {
    const sql = renderOne(condition, values);
    if (sql !== "") {
      parts.push(parts.length === 0 ? sql : `${condition.join} ${sql}`);
    }
  }
  return parts.join(" ");
}

/**
 * Écrit une seule condition en SQL (comparaison, IN, NULL, recherche ou groupe).
 * Utilisée par : render (db/conditions.ts).
 */
function renderOne(condition: Condition, values: SqlParam[]): string {
  switch (condition.kind) {
    case "compare":
      return `${condition.column} ${condition.operator.toUpperCase()} ${bind(condition.value, values)}`;
    case "in":
      return condition.values.length === 0
        ? "FALSE"
        : `${condition.column} IN (${condition.values.map((value) => bind(value, values)).join(", ")})`;
    case "null":
      return `${condition.column} IS ${condition.not ? "NOT " : ""}NULL`;
    case "search": {
      if (condition.text.trim() === "") return "";
      const document = condition.columns
        .map((column) => `coalesce(${column}, '')`)
        .join(" || ' ' || ");
      return `to_tsvector(${SEARCH_LANGUAGE}, ${document}) @@ plainto_tsquery(${SEARCH_LANGUAGE}, ${bind(condition.text, values)})`;
    }
    case "group": {
      const inner = render(condition.conditions, values);
      return inner === "" ? "" : `(${inner})`;
    }
  }
}
