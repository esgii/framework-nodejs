import type { AppEnv, FrameworkConfig } from "@carnet/framework";

const env = process.env;

/**
 * Lit une variable d'environnement, ou undefined si elle est absente ou vide.
 * Utilisée par : text, required, number, bool, list, appEnv (config.ts).
 */
function read(name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Lit une variable texte, avec une valeur par défaut.
 * Utilisée par : l'objet config (config.ts).
 */
function text(name: string, fallback: string): string {
  return read(name) ?? fallback;
}

/**
 * Lit une variable obligatoire : vide si elle manque, et le framework refuse alors de démarrer.
 * Utilisée par : l'objet config (config.ts).
 */
function required(name: string): string {
  return read(name) ?? "";
}

/**
 * Lit une variable numérique, avec une valeur par défaut.
 * Utilisée par : l'objet config (config.ts).
 */
function number(name: string, fallback: number): number {
  const value = read(name);
  return value === undefined ? fallback : Number(value);
}

/**
 * Lit une variable booléenne : seul "true" vaut true.
 * Utilisée par : l'objet config (config.ts).
 */
function bool(name: string, fallback: boolean): boolean {
  const value = read(name);
  return value === undefined ? fallback : value.toLowerCase() === "true";
}

/**
 * Lit une liste séparée par des virgules, sans éléments vides ("a, b,,c" donne ['a', 'b', 'c']).
 * Utilisée par : l'objet config (config.ts).
 */
function list(name: string, fallback: readonly string[]): readonly string[] {
  const value = read(name);
  if (value === undefined) return fallback;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/**
 * Donne le mode d'exécution : "production", "test", ou "development" pour toute autre valeur.
 * Utilisée par : l'objet config (config.ts).
 */
function appEnv(): AppEnv {
  const value = read("NODE_ENV");
  return value === "production" || value === "test" ? value : "development";
}

export const config: FrameworkConfig = {
  env: appEnv(),
  server: {
    host: text("HOST", "0.0.0.0"),
    port: number("PORT", 3000),
    bodyLimitBytes: number("BODY_LIMIT_BYTES", 1_000_000),
    // true seulement si l'API n'est joignable qu'à travers le reverse proxy (docker-compose le met).
    trustProxy: bool("TRUST_PROXY", false),
  },
  database: {
    url: required("DATABASE_URL"),
  },
  auth: {
    jwtSecret: required("JWT_SECRET"),
    jwtTtlSeconds: number("JWT_TTL_SECONDS", 3600),
    bcryptCost: number("BCRYPT_COST", 12),
  },
  cors: {
    enabled: bool("CORS_ENABLED", false),
    origins: list("CORS_ORIGINS", []),
  },
  uploads: {
    dir: text("UPLOAD_DIR", "uploads"),
    maxBytes: number("UPLOAD_MAX_BYTES", 5_000_000),
    allowedTypes: list("UPLOAD_ALLOWED_TYPES", [
      "image/jpeg",
      "image/png",
      "image/webp",
    ]),
  },
  securityHeaders: {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  },
  rateLimit: {
    max: number("RATE_LIMIT_MAX", 100),
    windowMs: number("RATE_LIMIT_WINDOW_MS", 60_000),
  },
  compression: {
    thresholdBytes: number("COMPRESSION_THRESHOLD_BYTES", 1024),
  },
  api: {
    defaultVersion: text("API_DEFAULT_VERSION", "v1"),
  },
};
