import { RouteError } from "./errors.js";
import { getRouteByName, isFrozen } from "./registry.js";
import { versionedPath } from "./version.js";

export type UrlParams = Readonly<Record<string, string | number>>;

const PARAM = /\{([A-Za-z_][A-Za-z0-9_]*)(\*?)\}/g;

/**
 * Génère l'URL d'une route à partir de son nom et de ses paramètres, version comprise.
 * Utilisée par : fileUrl (apps/api/src/files.ts).
 */
export function url(name: string, params: UrlParams = {}): string {
  if (!isFrozen()) {
    throw new RouteError(
      `url("${name}") : le registre n'est pas figé, appeler Route.freeze() au démarrage`,
    );
  }
  const route = getRouteByName(name);
  if (route === undefined) {
    throw new RouteError(`url() : route inconnue « ${name} »`);
  }

  const used = new Set<string>();
  const path = versionedPath(route).replace(
    PARAM,
    (_match, param: string, wildcard: string) => {
      const value = params[param];
      if (value === undefined) {
        throw new RouteError(
          `url("${name}") : paramètre « ${param} » manquant`,
        );
      }
      const text = String(value);
      if (text === "") {
        throw new RouteError(`url("${name}") : paramètre « ${param} » vide`);
      }
      used.add(param);
      return wildcard === "*"
        ? text.split("/").map(encodeURIComponent).join("/")
        : encodeURIComponent(text);
    },
  );

  const extra = Object.keys(params).filter((key) => !used.has(key));
  if (extra.length > 0) {
    throw new RouteError(
      `url("${name}") : paramètre(s) inconnu(s) pour cette route : ${extra.join(", ")}`,
    );
  }
  return path;
}
