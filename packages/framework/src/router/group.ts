import type { Middleware } from "../types.js";
import { RouteError } from "./errors.js";
import { getGroupStack, type GroupContext } from "./registry.js";
import { assertVersion } from "./version.js";

export interface GroupOptions {
  prefix?: string;
  middleware?: readonly Middleware[];
  name?: string;
}

/**
 * Assemble des morceaux de chemin avec un seul « / » entre chaque, un au début et aucun à la fin.
 * Utilisée par : register (router/route.ts).
 */
export function joinPaths(...parts: readonly string[]): string {
  const segments = parts
    .flatMap((part) => part.split("/"))
    .filter((s) => s !== "");
  return "/" + segments.join("/");
}

/**
 * Déclare un groupe de routes qui partagent un préfixe de chemin, un préfixe de nom et des middlewares.
 * Utilisée par : Route.group (router/route.ts), registerRoutes (apps/api/src/routes.ts).
 */
export function group(options: GroupOptions, callback: () => unknown): void {
  withGroup(
    {
      prefix: options.prefix ?? "",
      namePrefix: options.name ?? "",
      middlewares: [...(options.middleware ?? [])],
      version: undefined,
    },
    callback,
  );
}

/**
 * Déclare des routes dans une version d'API (v2…).
 * Utilisée par : Route.version (router/route.ts), registerRoutes (apps/api/src/routes.ts).
 */
export function version(name: string, callback: () => unknown): void {
  assertVersion(name);
  withGroup(
    { prefix: "", namePrefix: "", middlewares: [], version: name },
    callback,
  );
}

/**
 * Empile le contexte d'un groupe pendant son callback, puis le dépile toujours.
 * Utilisée par : group, version (router/group.ts).
 */
function withGroup(context: GroupContext, callback: () => unknown): void {
  const stack = getGroupStack();
  stack.push(context);
  try {
    const result = callback();
    if (result instanceof Promise) {
      throw new RouteError(
        "Route.group : le callback doit être synchrone (pas de async ni de Promise).",
      );
    }
  } finally {
    stack.pop();
  }
}
