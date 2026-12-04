import { describe, expect, it } from "vitest";
import { isUniqueViolation } from "../../src/index.js";

describe("isUniqueViolation", () => {
    it("reconnaît le code 23505 de PostgreSQL (contrainte UNIQUE)", () => {
        expect(isUniqueViolation(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe(true);
    });

    it("ignore les autres erreurs", () => {
        expect(isUniqueViolation(Object.assign(new Error("not null"), { code: "23502" }))).toBe(false);
        expect(isUniqueViolation(new Error("panne"))).toBe(false);
        expect(isUniqueViolation("23505")).toBe(false);
    });
});
