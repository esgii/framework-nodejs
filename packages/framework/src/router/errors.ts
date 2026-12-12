/**
 * Erreur de déclaration de routes, levée au démarrage (motif invalide, nom en double, registre figé…).
 * Utilisée par : router/compile.ts, router/group.ts, router/registry.ts, router/url.ts, router/version.ts.
 */
export class RouteError extends Error {
  override name = "RouteError";
}
