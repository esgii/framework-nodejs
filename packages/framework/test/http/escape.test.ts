// APP-27 : un commentaire est du texte brut, échappé à l'affichage (§ 3.2).
import { describe, expect, it } from "vitest";
import { escapeHtml } from "../../src/index.ts";

describe("escapeHtml", () => {
    it("remplace les cinq caractères qui ont un sens en HTML", () => {
        expect(escapeHtml(`<a href="x" title='y'>A & B</a>`)).toBe(
            "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;A &amp; B&lt;/a&gt;",
        );
    });

    it("rend une balise script inoffensive", () => {
        expect(escapeHtml("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
    });

    it("laisse un texte ordinaire tel quel (accents, emoji, retours à la ligne)", () => {
        expect(escapeHtml("Très beau\nvoyage 🌍")).toBe("Très beau\nvoyage 🌍");
    });

    it("échappe même un texte qui ressemble déjà à une entité : à n'appeler qu'une fois, à l'affichage", () => {
        expect(escapeHtml("&")).toBe("&amp;");
        expect(escapeHtml(escapeHtml("&"))).toBe("&amp;amp;");
    });
});
