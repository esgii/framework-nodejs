import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { finished } from "node:stream/promises";
import { createDatabase } from "../db/connection.js";
import { toHandle } from "../db/handle.js";
import { readBody } from "../http/body.js";
import { buildContext, parseTarget } from "../http/context.js";
import { toErrorResponse } from "../http/error-handler.js";
import { BadRequestError, HttpError } from "../http/errors.js";
import { send } from "../http/send.js";
import { EventStream } from "../http/sse.js";
import { validateAndRun } from "../http/validate.js";
import { compose } from "../middleware/compose.js";
import { cors } from "../middleware/cors.js";
import { logger } from "../middleware/logger.js";
import { securityHeaders } from "../middleware/security-headers.js";
import { getRoutes } from "../router/registry.js";
import { createResolver, type RouteMatch } from "../router/resolve.js";
import { Route } from "../router/route.js";
import type { Context, HttpResponse, Middleware } from "../types.js";
import type { FrameworkConfig } from "./config.js";
import { buildChain, withErrorHandling } from "./pipeline.js";
import { validateConfig } from "./validate-config.js";
import { WebSocketConnection } from "../websocket/connection.js";
import {
  guard,
  handshakeKey,
  websocketHandler,
  writeHandshake,
  writeRefusal,
  type WebSocketHandler,
} from "../websocket/upgrade.js";

const SWITCHED: HttpResponse = { status: 101, headers: {}, body: null };

export interface KernelStatus {
  readonly listening: boolean;
  readonly paused: boolean;
  readonly port: number;
  readonly host: string;
}

export interface Kernel {
  use(middleware: Middleware): void;
  start(): Promise<void>;
  halt(): Promise<void>;
  pause(): void;
  resume(): void;
  moveTo(port: number, host: string): Promise<void>;
  status(): KernelStatus;
  stop(): Promise<void>;
}

/**
 * Crée le kernel : valide la config, ouvre la base, fige les routes et prépare le serveur HTTP et WebSocket.
 * Utilisée par : createApp (apps/api/src/app.ts).
 */
export function createKernel(config: FrameworkConfig): Kernel {
  validateConfig(config);

  const db = createDatabase(config.database.url, console.error);
  const handle = toHandle(db);

  Route.freeze(config.api.defaultVersion);
  const resolver = createResolver(getRoutes());

  const trustProxy = config.server.trustProxy ?? false;

  const env = config.env === "production" ? "production" : "development";
  const onError = (error: unknown): HttpResponse =>
      toErrorResponse(error, env, console.error);

  const globals: Middleware[] = [
    logger(),
    securityHeaders(config.securityHeaders, onError),
    cors(config.cors, onError),
  ];

  let port = config.server.port;
  let host = config.server.host;
  let paused = false;

/**
 * Refuse la requête par un 503 quand le serveur est en pause (BON-04).
 * Utilisée par : respond, handleUpgrade (core/kernel.ts).
 */
  function refuseIfPaused(): void {
    if (paused) throw new HttpError(503, "SERVICE_UNAVAILABLE", "Server paused");
  }

/**
 * Fait passer une requête HTTP par la chaîne de middlewares et le contrôleur, et renvoie toujours une réponse.
 * Utilisée par : handleRequest (core/kernel.ts).
 */
  async function respond(req: IncomingMessage): Promise<HttpResponse> {
    let failure: unknown = undefined;
    let match: RouteMatch | undefined;
    let body: unknown = undefined;
    try {
      refuseIfPaused();
      match = resolver.resolve(String(req.method), parseTarget(req.url).path);
      body = await readBody(req, config.server.bodyLimitBytes);
    } catch (error: unknown) {
      failure = error;
    }

    const ctx = buildContext(
        req,
        match?.resolved ?? null,
        match?.params ?? {},
        trustProxy,
        body,
        handle,
    );
    const handler = async (c: Context): Promise<HttpResponse> => {
      if (match === undefined || failure !== undefined) throw failure;
      return validateAndRun(match.route.schemas, match.route.controller)(c);
    };

    const run = withErrorHandling(
        compose(buildChain(globals, match?.route), handler),
        onError,
    );
    return run(ctx);
  }

/**
 * Traite une requête HTTP de bout en bout : construit la réponse puis l'écrit, ou envoie une 500 si l'écriture échoue.
 * Utilisée par : le serveur node:http de createKernel (core/kernel.ts).
 */
  async function handleRequest(
      req: IncomingMessage,
      res: ServerResponse,
  ): Promise<void> {
    try {
      const response = await respond(req);
      track(response.body);
      await send(res, response);
    } catch (error: unknown) {
      await send(res, onError(error));
    }
  }

  const eventStreams = new Set<EventStream>();

/**
 * Garde la trace d'un flux SSE ouvert, pour pouvoir le fermer à l'arrêt.
 * Utilisée par : handleRequest (core/kernel.ts).
 */
  function track(body: unknown): void {
    if (!(body instanceof EventStream)) return;
    eventStreams.add(body);
    body.once("close", () => eventStreams.delete(body));
  }

  const connections = new Set<WebSocketConnection>();

/**
 * Lance le contrôleur WebSocket et ferme la connexion (1011) s'il plante.
 * Utilisée par : handleUpgrade (core/kernel.ts).
 */
  async function serve(
      handler: WebSocketHandler,
      ctx: Context,
      connection: WebSocketConnection,
  ): Promise<void> {
    try {
      await handler(ctx, connection);
    } catch (error: unknown) {
      console.error(error);
      connection.close(1011, "Internal error");
    }
  }

/**
 * Traite une demande de connexion WebSocket : route, poignée de main, middlewares de la route, puis 101 et contrôleur.
 * Utilisée par : l'événement « upgrade » du serveur dans createKernel (core/kernel.ts).
 */
  async function handleUpgrade(
      req: IncomingMessage,
      socket: Duplex,
      head: Buffer,
  ): Promise<void> {
    const run = withErrorHandling(async (): Promise<HttpResponse> => {
      refuseIfPaused();
      const match = resolver.resolve(
          String(req.method),
          parseTarget(req.url).path,
      );
      const handler = websocketHandler(match.route.controller);
      if (handler === undefined)
        throw new BadRequestError(
            "This route does not accept WebSocket connections",
        );
      const key = handshakeKey(req);
      const ctx = buildContext(
          req,
          match.resolved,
          match.params,
          trustProxy,
          undefined,
          handle,
      );

      return compose(
          buildChain([], match.route),
          async (c: Context): Promise<HttpResponse> => {
            writeHandshake(socket, key);
            const connection = new WebSocketConnection(
                socket,
                head,
                config.server.bodyLimitBytes,
                (error) => console.error(error),
            );
            connections.add(connection);
            connection.onClose(() => connections.delete(connection));
            void serve(handler, c, connection);
            return SWITCHED;
          },
      )(ctx);
    }, onError);

    const response = await run(undefined);
    if (response !== SWITCHED) writeRefusal(socket, response);
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    guard(socket);
    void handleUpgrade(req, socket, head);
  });

/**
 * Écoute sur l'adresse courante et branche les signaux d'arrêt ; sans effet si le serveur écoute déjà.
 * Utilisée par : start et moveTo du kernel (core/kernel.ts).
 */
  function listen(): Promise<void> {
    if (server.listening) return Promise.resolve();
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
        process.once("SIGTERM", onSignal);
        process.once("SIGINT", onSignal);
        resolve();
      });
    });
  }

/**
 * Arrête d'écouter sans fermer la base : ferme les WebSocket et les flux SSE, puis attend les requêtes en cours.
 * Utilisée par : stop, halt et moveTo du kernel (core/kernel.ts).
 */
  async function closeServer(): Promise<void> {
    for (const connection of connections)
      connection.close(1001, "Server shutting down");
    if (!server.listening) return;
    const streams = [...eventStreams];
    for (const stream of streams) stream.close();
    await Promise.allSettled(streams.map((stream) => finished(stream)));
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
  }

/**
 * Arrête le serveur proprement (closeServer), puis ferme la base.
 * Utilisée par : onSignal (core/kernel.ts), et App.stop (apps/api/src/app.ts).
 */
  async function stop(): Promise<void> {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    await closeServer();
    await db.close();
  }

/**
 * Déclenche un arrêt propre sur SIGTERM (docker stop) ou SIGINT (Ctrl+C).
 * Utilisée par : listen et stop du kernel (core/kernel.ts).
 */
  function onSignal(signal: NodeJS.Signals): void {
    console.log(`[kernel] ${signal} reçu : arrêt propre (requêtes en cours terminées, puis base fermée)`);
    void stop().then(() => console.log("[kernel] arrêt terminé : serveur et base fermés"));
  }

  return {
    use(middleware) {
      globals.push(middleware);
    },

    start: listen,

    halt: closeServer,

    pause() {
      paused = true;
    },

    resume() {
      paused = false;
    },

    async moveTo(nextPort, nextHost) {
      const wasListening = server.listening;
      await closeServer();
      port = nextPort;
      host = nextHost;
      if (wasListening) await listen();
    },

    status() {
      return { listening: server.listening, paused, port, host };
    },

    stop,
  };
}