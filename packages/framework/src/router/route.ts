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

/** Objet renvoyé par Route.get/post/... pour chaîner .name() et .middleware(). */
export interface RouteBuilder {
  name(name: string): RouteBuilder;
  middleware(...middlewares: Middleware[]): RouteBuilder;
  /** La définition enregistrée, utile pour les tests et le débogage. */
  readonly definition: Readonly<RouteDefinition>;
}

function register(
  method: HttpMethod,
  path: string,
  controller: RouteController,
  options: RouteOptions = {},
): RouteBuilder {
  // Avec exactOptionalPropertyTypes, une clé optionnelle doit être absente,
  // pas présente avec la valeur undefined : on ne l'ajoute que si elle existe.
  const schemas: RouteSchemas = {};
  if (options.body !== undefined) schemas.body = options.body;
  if (options.query !== undefined) schemas.query = options.query;

  // Lu maintenant, pendant que le groupe est encore sur la pile : si .name()
  // est appelé plus tard, hors du groupe, le nom reste correct.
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
      // Le nom stocké est le nom final, préfixes de groupes compris.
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

/**
 * Options d'une route dont le schéma du corps produit le type B (VAL-07).
 * Le même B sert au contrôleur : la sortie du validateur est l'entrée du contrôleur.
 */
export type TypedRouteOptions<B> = Omit<RouteOptions, "body"> & {
  body?: Schema<B>;
};

/**
 * Signature commune de Route.get/post/... :
 * - P : les paramètres du chemin, déduits du contrôleur s'il est annoté ;
 * - B : le corps, déduit du schéma `body` des options.
 *
 *   Route.post('/journeys', ({ body }) => created(body), { body: createJourney });
 *   // body est typé { title: string; visibility: 'public' | 'private' }
 *
 * Un contrôleur qui attend un autre corps que celui du schéma ne compile pas.
 */
type Declare = <P extends Record<string, string> = Record<string, string>, B = unknown>(
  path: string,
  controller: Controller<P, B>,
  options?: TypedRouteOptions<B>,
) => RouteBuilder;

/** Fabrique la fonction de déclaration d'une méthode HTTP. */
function declare(method: HttpMethod): Declare {
  return (path, controller, options) => register(method, path, controller, options);
}

/**
 * Point d'entrée statique, style Laravel : aucune instance à créer.
 *
 *   Route.get('/journeys/{id}', show).name('journeys.show').middleware(auth);
 */
export const Route = {
  get: declare("GET"),
  post: declare("POST"),
  put: declare("PUT"),
  patch: declare("PATCH"),
  delete: declare("DELETE"),
  group,
  /** Déclare des routes dans une version : Route.version('v2', () => { ... }). */
  version,
  /** Remet le registre à zéro. Réservé aux tests (appelé par test/setup.ts). */
  clear: resetRegistry,
  /**
   * Fige le registre, vérifie l'unicité des noms et donne la version par défaut
   * aux routes qui n'en ont pas. Appelé par le kernel au démarrage :
   * Route.freeze(config.api.defaultVersion).
   */
  freeze: freezeRegistry,
};
