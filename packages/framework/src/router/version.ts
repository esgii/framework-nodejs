import { RouteError } from "./errors.js";

const VERSION = /^v\d+$/;

/**
 * Lève une RouteError si la version n'est pas de la forme v1, v2…
 * Utilisée par : version (router/group.ts), freezeRegistry (router/registry.ts), register (router/route.ts).
 */
export function assertVersion(name: string): void {
  if (!VERSION.test(name)) {
    throw new RouteError(
      `Version invalide « ${name} » : attendu v1, v2… (lettre v puis un nombre)`,
    );
  }
}

/**
 * Renvoie le chemin complet d'une route, version comprise ('/journeys' en v2 → '/v2/journeys').
 * Utilisée par : createResolver (router/resolve.ts), url (router/url.ts).
 */
export function versionedPath(route: {
  readonly path: string;
  readonly version: string | undefined;
}): string {
  if (route.version === undefined) return route.path;
  return route.path === "/" ? `/${route.version}` : `/${route.version}${route.path}`;
}
