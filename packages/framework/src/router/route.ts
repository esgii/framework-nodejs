import type {
  Controller,
  HttpMethod,
  Schema,
  Middleware,
  RouteDefinition,
  RouteController,
  RouteOptions,
  RouteSchemas,
} from "../types.js";
import {
  addRoute,
  assertNotFrozen,
  currentMiddlewares,
  currentNamePrefix,
  currentPrefix,
  currentVersion,
  freezeRegistry,
  resetRegistry,
} from "./registry.js";
import { group, joinPaths, version } from "./group.js";
import { assertVersion } from "./version.js";

export interface RouteBuilder {
  name(name: string): RouteBuilder;
  middleware(...middlewares: Middleware[]): RouteBuilder;
  readonly definition: Readonly<RouteDefinition>;
}

/**
 * Enregistre une route avec les préfixes, middlewares et version des groupes en cours, et renvoie de quoi chaîner .name() et .middleware().
 * Utilisée par : declare (router/route.ts).
 */
function register(
  method: HttpMethod,
  path: string,
  controller: RouteController,
  options: RouteOptions = {},
): RouteBuilder {
  const schemas: RouteSchemas = {};
  if (options.body !== undefined) schemas.body = options.body;
  if (options.query !== undefined) schemas.query = options.query;

  const namePrefix = currentNamePrefix();

  if (options.version !== undefined) assertVersion(options.version);

  const def: RouteDefinition = {
    method,
    path: joinPaths(currentPrefix(), path),
    controller,
    middlewares: [...currentMiddlewares(), ...(options.middleware ?? [])],
    name: undefined,
    version: options.version ?? currentVersion(),
    schemas,
  };
  addRoute(def);

  const builder: RouteBuilder = {
    name(name) {
      assertNotFrozen();
      def.name = namePrefix + name;
      return builder;
    },
    middleware(...middlewares) {
      assertNotFrozen();
      def.middlewares.push(...middlewares);
      return builder;
    },
    definition: def,
  };

  if (options.name !== undefined) builder.name(options.name);
  return builder;
}

export type TypedRouteOptions<B> = Omit<RouteOptions, "body"> & {
  body?: Schema<B>;
};

type Declare = <P extends Record<string, string> = Record<string, string>, B = unknown>(
  path: string,
  controller: Controller<P, B>,
  options?: TypedRouteOptions<B>,
) => RouteBuilder;

/**
 * Fabrique la fonction de déclaration d'une méthode HTTP (Route.get, Route.post…).
 * Utilisée par : l'objet Route (router/route.ts).
 */
function declare(method: HttpMethod): Declare {
  return (path, controller, options) => register(method, path, controller, options);
}

/**
 * Point d'entrée pour déclarer les routes : Route.get, post, put, patch, delete, group, version, clear, freeze.
 * Utilisée par : registerRoutes (apps/api/src/routes.ts), createKernel (core/kernel.ts), test/setup.ts.
 */
export const Route = {
  get: declare("GET"),
  post: declare("POST"),
  put: declare("PUT"),
  patch: declare("PATCH"),
  delete: declare("DELETE"),
  group,
  version,
  clear: resetRegistry,
  freeze: freezeRegistry,
};
