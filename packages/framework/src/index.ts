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

export { EventStream, formatEvent, sse } from "./http/sse.ts";
export type { EventChannel, EventStreamOpener, ServerEvent, SseOptions } from "./http/sse.ts";
export { createEventHub } from "./realtime/hub.ts";
export type { EventHub } from "./realtime/hub.ts";

export { escapeHtml } from "./http/escape.ts";

export { registerSerializer } from "./http/serializers.ts";
export type { SerializerFn } from "./http/serializers.ts";

export { readMultipart } from "./http/multipart.ts";
export type { MultipartBody, UploadedFile } from "./http/multipart.ts";
export { saveUpload } from "./files/storage.ts";
export type { StoredFile } from "./files/storage.ts";
export { serveFile, serveUploads } from "./files/serve.ts";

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
  CompressionConfig,
  ServerConfig,
  UploadsConfig,
} from "./core/config.js";

export { ConfigError, validateConfig } from "./core/validate-config.js";
export type { ConfigIssue } from "./core/validate-config.js";
export { Route } from "./router/route.js";
export type { RouteBuilder, TypedRouteOptions } from "./router/route.js";
export type { GroupOptions } from "./router/group.js";
export { RouteError } from "./router/errors.js";
export { url } from "./router/url.js";
export type { UrlParams } from "./router/url.js";
export { logger } from "./middleware/logger.js";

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
export { createKernel } from "./core/kernel.js";
export type { Kernel, KernelStatus } from "./core/kernel.js";
export {
  createRateLimit,
  type RateLimitOptions,
} from "./middleware/rate-limit.ts";
export { compression } from "./middleware/compression.ts";
export { isUniqueViolation } from "./db/connection.ts";
export { signToken } from "./security/token.ts";
export { ROLES } from "./security/token.ts";
export type { Role, TokenPayload } from "./security/token.ts";

export { websocket } from "./websocket/upgrade.ts";
export type { WebSocketHandler } from "./websocket/upgrade.ts";
export { WebSocketConnection } from "./websocket/connection.ts";
export type { CloseListener, MessageListener } from "./websocket/connection.ts";
export { createRooms } from "./websocket/rooms.ts";
export type { RoomMember, Rooms } from "./websocket/rooms.ts";

// Interface en ligne de commande (BON-04, § 4.4) : piloter le serveur depuis un terminal (node:readline).
export { createCli, describeStatus, parseCommand, parsePort } from "./cli/cli.js";
export type { Cli, CliOptions, Command } from "./cli/cli.js";