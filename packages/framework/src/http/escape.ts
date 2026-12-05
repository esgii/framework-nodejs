/**
 * Échappe un texte saisi par un utilisateur avant de l'afficher.
 * « <script>alert(1)</script> » devient « &lt;script&gt;alert(1)&lt;/script&gt; » :
 * un navigateur l'affiche comme du texte, sans jamais l'exécuter (protection contre le XSS).
 *
 * Les cinq caractères qui ont un sens en HTML sont remplacés par leur entité.
 * « & » passe EN PREMIER : sinon le « & » de « &lt; », ajouté juste avant, serait échappé à son tour.
 *
 * Le texte est stocké tel quel en base (texte brut) : on n'échappe qu'au moment de l'afficher,
 * une seule fois, sinon « & » deviendrait « &amp;amp; ».
 */
export function escapeHtml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
