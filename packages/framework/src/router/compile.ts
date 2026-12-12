import { RouteError } from "./errors.js";

export interface CompiledPattern {
  readonly pattern: string;
  readonly regex: RegExp;
  readonly names: readonly string[];
  readonly isStatic: boolean;
}

type Token =
  | { readonly kind: "literal"; readonly value: string }
  | {
      readonly kind: "param";
      readonly name: string;
      readonly wildcard: boolean;
    };

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Échappe les caractères spéciaux d'une RegExp dans un texte.
 * Utilisée par : compile (router/compile.ts).
 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Découpe un segment de motif ('{name}.json', 'users') en morceaux littéraux et en paramètres.
 * Utilisée par : compile (router/compile.ts).
 */
function tokenize(segment: string, pattern: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;

  while (position < segment.length) {
    const open = segment.indexOf("{", position);
    const close = segment.indexOf("}", position);

    if (close !== -1 && (open === -1 || close < open)) {
      throw new RouteError(
        `Accolade fermante sans accolade ouvrante dans « ${pattern} »`,
      );
    }
    if (open === -1) {
      tokens.push({ kind: "literal", value: segment.slice(position) });
      return tokens;
    }
    if (open > position) {
      tokens.push({ kind: "literal", value: segment.slice(position, open) });
    }
    const inner = segment.slice(open + 1, close);
    if (close === -1 || inner.includes("{")) {
      throw new RouteError(`Accolade non fermée dans « ${pattern} »`);
    }
    const wildcard = inner.endsWith("*");
    tokens.push({
      kind: "param",
      name: wildcard ? inner.slice(0, -1) : inner,
      wildcard,
    });
    position = close + 1;
  }
  return tokens;
}

/**
 * Compile un motif de route en RegExp, ou lève une RouteError au démarrage s'il est invalide.
 * Utilisée par : createResolver (router/resolve.ts).
 */
export function compile(pattern: string): CompiledPattern {
  const segments = pattern.split("/").filter((segment) => segment !== "");
  const names: string[] = [];
  let source = "";

  for (const [index, segment] of segments.entries()) {
    const tokens = tokenize(segment, pattern);
    let previousWasParam = false;
    source += "/";

    for (const token of tokens) {
      if (token.kind === "literal") {
        source += escapeRegExp(token.value);
        previousWasParam = false;
        continue;
      }
      if (token.name === "") {
        throw new RouteError(`Nom de paramètre vide dans « ${pattern} »`);
      }
      if (!PARAM_NAME.test(token.name)) {
        throw new RouteError(
          `Nom de paramètre invalide « ${token.name} » dans « ${pattern} » (lettres, chiffres et _ uniquement)`,
        );
      }
      if (names.includes(token.name)) {
        throw new RouteError(
          `Paramètre « ${token.name} » en double dans « ${pattern} »`,
        );
      }
      if (previousWasParam) {
        throw new RouteError(
          `Deux paramètres collés sans séparateur dans « ${pattern} »`,
        );
      }
      if (
        token.wildcard &&
        (index !== segments.length - 1 || tokens.length !== 1)
      ) {
        throw new RouteError(
          `« {${token.name}*} » doit occuper tout le dernier segment dans « ${pattern} »`,
        );
      }
      names.push(token.name);
      source += token.wildcard
        ? `(?<${token.name}>.+)`
        : `(?<${token.name}>[^/]+)`;
      previousWasParam = true;
    }
  }

  return {
    pattern,
    regex: new RegExp(`^${source}/?$`),
    names,
    isStatic: names.length === 0,
  };
}

/**
 * Teste un chemin contre un motif compilé et renvoie les paramètres capturés, ou null.
 * Utilisée par : resolve, allowedMethods de createResolver (router/resolve.ts).
 */
export function matchPattern(
  compiled: CompiledPattern,
  path: string,
): Record<string, string> | null {
  const match = compiled.regex.exec(path);
  if (match === null) return null;
  return { ...match.groups };
}
