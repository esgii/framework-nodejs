export type { Infer, Validator } from "./validation/schema.ts";
export { createValidator } from "./validation/schema.ts";
export { v } from "./validation/index.ts";
export type { StringOptions } from "./validation/string.ts";
export type { NumberOptions } from "./validation/number.ts";
export type { BooleanOptions } from "./validation/primitives.ts";
export type { ArrayOptions } from "./validation/array.ts";
export type { ObjectOutput, Shape } from "./validation/object.ts";
export type * from "./types.ts";
export {
  created,
  html,
  json,
  noContent,
  stream,
  text,
} from "./http/response.ts";

// L'app ajoute ses propres formats (XML, CSV...) sans toucher au framework .
export { registerSerializer } from "./http/serializers.ts";
export type { SerializerFn } from "./http/serializers.ts";

// Les erreurs que l'app peut lancer : le gestionnaire les envoie au format unique .
// La classe HttpError remplace ici l'interface du même nom venue de types.ts :
// elle l'implémente, donc rien ne change pour ceux qui l'utilisaient comme type.
export {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
  InternalError,
  MethodNotAllowedError,
  NotFoundError,
  PayloadTooLargeError,
  TooManyRequestsError,
  UnauthorizedError,
  UnprocessableError,
  UnsupportedMediaTypeError,
} from "./http/errors.ts";

export type {
  AppEnv,
  ApiConfig,
  AuthConfig,
  CorsConfig,
  DatabaseConfig,
  FrameworkConfig,
  RateLimitConfig,
  ServerConfig,
  UploadsConfig,
} from "./core/config.js";

export { ConfigError, validateConfig } from "./core/validate-config.js";

// Le kernel : valide la config, ouvre la base, prépare les routes, lance le serveur (§ 2.1).
export { createKernel } from "./core/kernel.js";
export type { Kernel } from "./core/kernel.js";
export type { ConfigIssue } from "./core/validate-config.js";
export { Route } from "./router/route.js";
export type { RouteBuilder } from "./router/route.js";
export type { GroupOptions } from "./router/group.js";
export { RouteError } from "./router/errors.js";
// Générer l'URL d'une route nommée, version comprise : url("journeys.show", { journeyId: 3 }).
export { url } from "./router/url.js";
export type { UrlParams } from "./router/url.js";
export { logger } from "./middleware/logger.js";

// La connexion (createDatabase) reste interne : c'est le kernel qui l'ouvre et la ferme.
// L'app ne reçoit qu'une poignée opaque (ctx.db), à passer au Query Builder : aucune
// méthode query(sql), donc aucune requête brute possible (§ 2.7).
export type { QueryResult } from "./db/connection.ts";
export { ping, transaction } from "./db/handle.ts";
export type { DbHandle } from "./db/handle.ts";
export {
  defineTable,
  IdentifierError,
  sortColumn,
  UnknownSortKeyError,
} from "./db/identifiers.ts";
export type { SortMap, Table } from "./db/identifiers.ts";
export { from, QueryError, SelectQuery } from "./db/select.ts";
export type {
  Column,
  Direction,
  Operator,
  Page,
  SqlParam,
  SqlQuery,
  SqlValue,
} from "./db/select.ts";
export {
  deleteFrom,
  DeleteQuery,
  insert,
  InsertQuery,
  update,
  UpdateQuery,
} from "./db/write.ts";
export type { Row } from "./db/write.ts";
export { RowDecodeError } from "./db/decode.ts";
export type { Decoder } from "./db/decode.ts";
export { isUniqueViolation } from "./db/connection.ts";
export type { DatabaseHandle } from "./db/connection.ts";
export {
  hashPassword,
  MAX_PASSWORD_BYTES,
  PasswordError,
  verifyPassword,
} from "./security/password.ts";
export { authenticate } from "./middleware/auth.ts";
export type { AuthOptions } from "./middleware/auth.ts";
export { requireRole } from "./middleware/role.ts";
// Jetons de connexion (SEC-02) : l'app signe un jeton à la connexion.
export { signToken } from "./security/token.ts";
export type { Role, TokenPayload } from "./security/token.ts";
