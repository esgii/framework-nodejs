import { array } from "./array.ts";
import { number } from "./number.ts";
import { object } from "./object.ts";
import { boolean, enumOf } from "./primitives.ts";
import { email, string } from "./string.ts";

/**
 * Regroupe tous les validateurs : v.string(), v.number(), v.object({…})…
 * Utilisée par : les schémas et les décodeurs de lignes de l'API (apps/api/src/schemas.ts, queries/, controllers/).
 */
export const v = {
    string,
    email,
    number,
    boolean,
    enum: enumOf,
    array,
    object,
};
