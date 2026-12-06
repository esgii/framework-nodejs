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

// Server-Sent Events (BON-01) : un contrôleur répond en flux d'événements avec sse(),
// sans écrire d'en-tête ; createEventHub() diffuse un événement à tous les abonnés d'une salle.
export { EventStream, formatEvent, sse } from "./http/sse.ts";
export type { EventChannel, EventStreamOpener, ServerEvent, SseOptions } from "./http/sse.ts";
export { createEventHub } from "./realtime/hub.ts";
export type { EventHub } from "./realtime/hub.ts";

// Échapper un texte saisi par un utilisateur avant de l'afficher (commentaires, APP-27).
export { escapeHtml } from "./http/escape.ts";

// L'app ajoute ses propres formats (XML, CSV...) sans toucher au framework .
export { registerSerializer } from "./http/serializers.ts";
export type { SerializerFn } from "./http/serializers.ts";

// Envoi de fichiers (FIL-01) : le contrôleur d'une route d'envoi lit le formulaire.
export { readMultipart } from "./http/multipart.ts";
export type { MultipartBody, UploadedFile } from "./http/multipart.ts";
// FIL-02 : puis le range dans le répertoire de stockage, sous un nom généré.
export { saveUpload } from "./files/storage.ts";
export type { StoredFile } from "./files/storage.ts";
// FIL-03 : et le renvoie en flux : Route.get('/uploads/{path*}', serveUploads(config.uploads)).
export { serveFile, serveUploads } from "./files/serve.ts";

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
export {
  hashPassword,
  MAX_PASSWORD_BYTES,
  PasswordError,
  verifyPassword,
} from "./security/password.ts";
export { authenticate } from "./middleware/auth.ts";
export type { AuthOptions } from "./middleware/auth.ts";
export { requireRole } from "./middleware/role.ts";
// Le kernel : valide la config, ouvre la base, prépare les routes, lance le serveur (§ 2.1).
export { createKernel } from "./core/kernel.js";
export type { Kernel, KernelStatus } from "./core/kernel.js";
export {
  createRateLimit,
  type RateLimitOptions,
} from "./middleware/rate-limit.ts";
export { compression } from "./middleware/compression.ts";
// Erreur « contrainte UNIQUE » de PostgreSQL (email déjà pris) : l'app en fait un 409.
export { isUniqueViolation } from "./db/connection.ts";
// Jetons de connexion (SEC-02) : l'app signe un jeton à la connexion.
export { signToken } from "./security/token.ts";
export type { Role, TokenPayload } from "./security/token.ts";

// WebSocket (BON-02, § 4.2) : trames écrites à la main, routes déclarées avec websocket(), rooms.
export { websocket } from "./websocket/upgrade.ts";
export type { WebSocketHandler } from "./websocket/upgrade.ts";
export { WebSocketConnection } from "./websocket/connection.ts";
export type { CloseListener, MessageListener } from "./websocket/connection.ts";
export { createRooms } from "./websocket/rooms.ts";
export type { RoomMember, Rooms } from "./websocket/rooms.ts";

// Interface en ligne de commande (BON-04, § 4.4) : piloter le serveur depuis un terminal (node:readline).
export { createCli, describeStatus, parseCommand, parsePort } from "./cli/cli.js";
export type { Cli, CliOptions, Command } from "./cli/cli.js";