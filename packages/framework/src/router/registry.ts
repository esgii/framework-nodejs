import type { Middleware, RouteDefinition } from "../types.js";
import { RouteError } from "./errors.js";
import { assertVersion } from "./version.js";

export interface GroupContext {
  readonly prefix: string;
  readonly namePrefix: string;
  readonly middlewares: readonly Middleware[];
  readonly version: string | undefined;
}

const routes: RouteDefinition[] = [];
const groupStack: GroupContext[] = [];
const names = new Map<string, RouteDefinition>();
let frozen = false;

/**
 * Lève une RouteError si le registre est déjà figé.
 * Utilisée par : addRoute (router/registry.ts), register et ses méthodes name, middleware (router/route.ts).
 */
export function assertNotFrozen(): void {
  if (frozen) {
    throw new RouteError(
      "Le registre de routes est figé (Route.freeze() a été appelé) : impossible de déclarer ou modifier une route.",
    );
  }
}

/** Utilisée par : url (router/url.ts). */
export function isFrozen(): boolean {
  return frozen;
}

/** Utilisée par : register (router/route.ts). */
export function addRoute(def: RouteDefinition): void {
  assertNotFrozen();
  routes.push(def);
}

/**
 * Fige le registre : vérifie l'unicité des noms et donne la version par défaut aux routes sans version.
 * Utilisée par : Route.freeze (router/route.ts), appelée par createKernel (core/kernel.ts).
 */
export function freezeRegistry(defaultVersion: string): void {
  if (frozen) return;
  assertVersion(defaultVersion);

  const found = new Map<string, RouteDefinition>();
  for (const route of routes) {
    if (route.name === undefined) continue;
    const existing = found.get(route.name);
    if (existing !== undefined) {
      throw new RouteError(
        `Nom de route en double : ${route.name} (${existing.method} ${existing.path} et ${route.method} ${route.path})`,
      );
    }
    found.set(route.name, route);
  }

  for (const route of routes) route.version ??= defaultVersion;
  for (const [name, route] of found) names.set(name, route);
  frozen = true;
}

/** Utilisée par : url (router/url.ts). */
export function getRouteByName(name: string): RouteDefinition | undefined {
  return names.get(name);
}

/** Utilisée par : createKernel (core/kernel.ts). */
export function getRoutes(): readonly RouteDefinition[] {
  return routes;
}

/** Utilisée par : withGroup (router/group.ts). */
export function getGroupStack(): GroupContext[] {
  return groupStack;
}

/**
 * Renvoie le préfixe de chemin des groupes en cours.
 * Utilisée par : register (router/route.ts).
 */
export function currentPrefix(): string {
  return groupStack.map((g) => g.prefix).join("");
}

/**
 * Renvoie le préfixe de nom des groupes en cours.
 * Utilisée par : register (router/route.ts).
 */
export function currentNamePrefix(): string {
  return groupStack.map((g) => g.namePrefix).join("");
}

/**
 * Renvoie les middlewares des groupes en cours, du plus externe au plus interne.
 * Utilisée par : register (router/route.ts).
 */
export function currentMiddlewares(): Middleware[] {
  return groupStack.flatMap((g) => g.middlewares);
}

/**
 * Renvoie la version fixée par le groupe le plus interne, ou undefined.
 * Utilisée par : register (router/route.ts).
 */
export function currentVersion(): string | undefined {
  return [...groupStack].reverse().find((g) => g.version !== undefined)
    ?.version;
}

/**
 * Vide le registre et le dé-fige.
 * Utilisée par : Route.clear (router/route.ts), appelée par test/setup.ts avant chaque test.
 */
export function resetRegistry(): void {
  routes.length = 0;
  groupStack.length = 0;
  names.clear();
  frozen = false;
}
