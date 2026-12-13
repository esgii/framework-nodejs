import {
  BadRequestError,
  MethodNotAllowedError,
  NotFoundError,
} from "../http/errors.js";
import type { HttpMethod, ResolvedRoute, RouteDefinition } from "../types.js";
import { compile, matchPattern, type CompiledPattern } from "./compile.js";
import { versionedPath } from "./version.js";

export interface RouteMatch {
  readonly route: RouteDefinition;
  readonly params: Record<string, string>;
  readonly resolved: ResolvedRoute;
}

export interface Resolver {
  resolve(method: string, path: string): RouteMatch;
}

interface Entry {
  readonly route: RouteDefinition;
  readonly resolved: ResolvedRoute;
}

interface DynamicRoute extends Entry {
  readonly compiled: CompiledPattern;
}

/**
 * Prépare la vue figée de la route donnée au contrôleur (nom, chemin, version).
 * Utilisée par : createResolver (router/resolve.ts).
 */
function toResolved(route: RouteDefinition, path: string): ResolvedRoute {
  return Object.freeze({
    name: route.name ?? null,
    path,
    version: route.version ?? "",
  });
}

const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/**
 * Retire le « / » final d'un chemin (sauf pour « / »).
 * Utilisée par : createResolver, resolve, allowedMethods (router/resolve.ts).
 */
function trimTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * Construit la clé « MÉTHODE chemin » d'une route sans paramètre.
 * Utilisée par : createResolver, resolve, allowedMethods (router/resolve.ts).
 */
function staticKey(method: string, path: string): string {
  return `${method} ${path}`;
}

/**
 * Décode les paramètres d'URL ('%C3%A9t%C3%A9' → 'été'), ou 400 si l'encodage est cassé.
 * Utilisée par : resolve de createResolver (router/resolve.ts).
 */
function decodeParams(raw: Record<string, string>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    try {
      params[name] = decodeURIComponent(value);
    } catch {
      throw new BadRequestError(`Malformed URL parameter "${name}"`);
    }
  }
  return params;
}

/**
 * Prépare la recherche des routes au démarrage et renvoie resolve(méthode, chemin) : route trouvée, 404 ou 405.
 * Utilisée par : createKernel (core/kernel.ts).
 */
export function createResolver(routes: readonly RouteDefinition[]): Resolver {
  const statics = new Map<string, Entry>();
  const dynamics: DynamicRoute[] = [];

  for (const route of routes) {
    const path = versionedPath(route);
    const compiled = compile(path);
    const resolved = toResolved(route, path);
    if (compiled.isStatic) {
      const key = staticKey(route.method, trimTrailingSlash(path));
      if (!statics.has(key)) statics.set(key, { route, resolved });
    } else {
      dynamics.push({ route, resolved, compiled });
    }
  }

/**
 * Liste les méthodes acceptées par un chemin, pour l'en-tête Allow d'une 405.
 * Utilisée par : resolve de createResolver (router/resolve.ts).
 */
  function allowedMethods(path: string): HttpMethod[] {
    const trimmed = trimTrailingSlash(path);
    return METHODS.filter(
      (method) =>
        statics.has(staticKey(method, trimmed)) ||
        dynamics.some(
          ({ route, compiled }) =>
            route.method === method && matchPattern(compiled, path) !== null,
        ),
    );
  }

  return {
    resolve(method, path) {
      const found = statics.get(staticKey(method, trimTrailingSlash(path)));
      if (found !== undefined) return { ...found, params: {} };

      for (const { route, resolved, compiled } of dynamics) {
        if (route.method !== method) continue;
        const raw = matchPattern(compiled, path);
        if (raw !== null) return { route, resolved, params: decodeParams(raw) };
      }

      const allowed = allowedMethods(path);
      if (allowed.length > 0) throw new MethodNotAllowedError(allowed);
      throw new NotFoundError("Route not found");
    },
  };
}
