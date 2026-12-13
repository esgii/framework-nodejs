export type AppEnv = "development" | "production" | "test";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly bodyLimitBytes: number;
  /**
   * true quand l'API n'est joignable qu'à travers un reverse proxy (Apache en production) :
   * l'IP du client est alors lue dans X-Forwarded-For. Absent : false, l'IP vient de la connexion.
   */
  readonly trustProxy?: boolean;
}

export interface DatabaseConfig {
  readonly url: string;
}

export interface AuthConfig {
  readonly jwtSecret: string;
  readonly jwtTtlSeconds: number;
  readonly bcryptCost: number;
}

export interface CorsConfig {
  readonly enabled: boolean;
  readonly origins: readonly string[];
}

export interface UploadsConfig {
  readonly dir: string;
  readonly maxBytes: number;
  readonly allowedTypes: readonly string[];
}

export interface RateLimitConfig {
  readonly max: number;
  readonly windowMs: number;
}

export interface CompressionConfig {
  /** Taille en octets en dessous de laquelle une réponse n'est pas compressée. */
  readonly thresholdBytes: number;
}

export interface ApiConfig {
  readonly defaultVersion: string;
}

export interface FrameworkConfig {
  readonly env: AppEnv;
  readonly server: ServerConfig;
  readonly database: DatabaseConfig;
  readonly auth: AuthConfig;
  readonly cors: CorsConfig;
  readonly uploads: UploadsConfig;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly rateLimit: RateLimitConfig;
  readonly compression: CompressionConfig;
  readonly api: ApiConfig;
}
