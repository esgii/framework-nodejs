import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { DbHandle } from "./db/handle.ts";

export type QueryParams = URLSearchParams;

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface FieldError {
  field: string;
  message: string;
  code: string;
}

export interface HttpError {
  status: number;
  code: string;
  message: string;
  details: FieldError[];
}

export interface AuthUser {
  id: string;
  role: string;
}

export interface ResolvedRoute {
  name: string | null;
  path: string;
  version: string;
}

export interface Context<P = Record<string, string>, B = unknown> {
  readonly req: IncomingMessage;
  readonly params: P;
  readonly query: QueryParams;
  readonly headers: IncomingHttpHeaders;
  readonly body: B;
  readonly ip: string;
  readonly version: string;
  user: AuthUser | null;
  readonly route: ResolvedRoute | null;
  readonly state: Map<string, unknown>;
  readonly db: DbHandle;
}

export type Next = () => Promise<HttpResponse>;

export type Middleware = (ctx: Context, next: Next) => Promise<HttpResponse>;

export type Controller<P = Record<string, string>, B = unknown> = (
  ctx: Context<P, B>,
) => HttpResponse | Promise<HttpResponse>;

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldError[] };

export interface Schema<T> {
  parse(input: unknown): ParseResult<T>;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteSchemas {
  body?: Schema<unknown>;
  query?: Schema<unknown>;
}

export interface RouteOptions extends RouteSchemas {
  name?: string;
  middleware?: readonly Middleware[];
  version?: string;
}
export type RouteController = {
  bivarianceHack(ctx: Context): HttpResponse | Promise<HttpResponse>;
}["bivarianceHack"];

export interface RouteDefinition {
  readonly method: HttpMethod;
  readonly path: string;
  readonly controller: RouteController;
  readonly middlewares: Middleware[];
  name: string | undefined;
  version: string | undefined;
  readonly schemas: RouteSchemas;
}
