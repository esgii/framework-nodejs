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

/** Marqueur interne : la chaîne de la route WebSocket a accepté la connexion (101 déjà envoyé). */
const SWITCHED: HttpResponse = { status: 101, headers: {}, body: null };

/** L'état du serveur, affiché par la commande status de la CLI (BON-04). */
export interface KernelStatus {
  readonly listening: boolean;
  readonly paused: boolean;
  readonly port: number;
  readonly host: string;
}

/** Ce que l'app reçoit : de quoi ajouter des middlewares, démarrer et arrêter le serveur. */
export interface Kernel {
  /** Ajoute un middleware global : il s'exécute pour toutes les requêtes, après ceux déjà ajoutés. */
  use(middleware: Middleware): void;
  /** Lance le serveur HTTP sur l'adresse courante (config.server au départ). Sans effet s'il écoute déjà. */
  start(): Promise<void>;
  /** BON-04 : arrête d'écouter SANS fermer la base, pour pouvoir relancer avec start(). */
  halt(): Promise<void>;
  /** BON-04 : en pause, toute requête reçoit un 503 au format d'erreur unique. */
  pause(): void;
  /** BON-04 : sort de la pause, les requêtes sont de nouveau traitées. */
  resume(): void;
  /** BON-04 : change l'adresse d'écoute ; si le serveur écoute, il est relancé sur la nouvelle. */
  moveTo(port: number, host: string): Promise<void>;
  /** BON-04 : écoute ou non, en pause ou non, et sur quelle adresse. */
  status(): KernelStatus;
  /** Arrêt définitif : arrête d'écouter, laisse finir les requêtes en cours, puis ferme la base. */
  stop(): Promise<void>;
}

/**
 * Crée le kernel (§ 2.1). Quatre étapes, dans cet ordre :
 *
 *   1. valider la config : une config fausse arrête tout ici, avant d'ouvrir quoi que ce soit ;
 *   2. créer la connexion à la base ;
 *   3. préparer les routes : figer le registre, puis construire le résolveur ;
 *   4. créer le serveur node:http (il n'écoute qu'à start()).
 *
 * Les routes doivent donc être déclarées AVANT createKernel : après le gel, Route.get() lève.
 */
export function createKernel(config: FrameworkConfig): Kernel {
  // 1. Lève ConfigError en nommant chaque valeur fautive.
  validateConfig(config);

  // 2. Le pool ne se connecte vraiment qu'à la première requête SQL.
  // Une connexion inactive coupée par la base est notée dans les logs, sans arrêter le serveur.
  const db = createDatabase(config.database.url, console.error);
  // Les contrôleurs ne reçoivent qu'une poignée : pas de db.query(sql) possible dans l'app (§ 2.7).
  const handle = toHandle(db);

  // 3. Les routes sans version reçoivent la version par défaut, puis sont compilées une fois.
  Route.freeze(config.api.defaultVersion);
  const resolver = createResolver(getRoutes());

  // Derrière Apache, l'IP du client (limite de débit, logs) vient de X-Forwarded-For.
  const trustProxy = config.server.trustProxy ?? false;

  // Les détails d'une erreur (message, pile) ne sont montrés qu'en développement.
  const env = config.env === "production" ? "production" : "development";
  const onError = (error: unknown): HttpResponse =>
      toErrorResponse(error, env, console.error);

  // Middlewares globaux exigés par le sujet, dans cet ordre (voir la doc MWO) ;
  // ceux ajoutés par kernel.use() viennent après.
  const globals: Middleware[] = [
    logger(),
    securityHeaders(config.securityHeaders, onError),
    cors(config.cors, onError),
  ];

  // BON-04 : l'adresse d'écoute et la pause peuvent changer pendant que le kernel tourne (CLI).
  let port = config.server.port;
  let host = config.server.host;
  let paused = false;

  /** En pause, toute requête (HTTP ou WebSocket) est refusée par un 503 au format d'erreur unique. */
  function refuseIfPaused(): void {
    if (paused) throw new HttpError(503, "SERVICE_UNAVAILABLE", "Server paused");
  }

  /** Traite une requête de bout en bout et renvoie toujours une réponse. */
  async function respond(req: IncomingMessage): Promise<HttpResponse> {
    // Une erreur avant le contrôleur (404, 405, 413, JSON invalide…) est gardée ici,
    // puis relancée au bout de la chaîne : les middlewares globaux tournent quand même
    // (journal, en-têtes de sécurité et CORS aussi sur les réponses d'erreur).
    let failure: unknown = undefined;
    let match: RouteMatch | undefined;
    let body: unknown = undefined;
    try {
      // String() : sur un serveur, Node donne toujours la méthode ; son type dit
      // undefined seulement parce qu'il sert aussi aux requêtes envoyées par un client.
      // En pause : l'erreur est gardée comme un 404, donc journal et en-têtes de sécurité quand même.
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
      // Le schéma de la route (VAL-07) passe avant le contrôleur : 422 sinon, corps nettoyé sinon.
      return validateAndRun(match.route.schemas, match.route.controller)(c);
    };

    const run = withErrorHandling(
        compose(buildChain(globals, match?.route), handler),
        onError,
    );
    return run(ctx);
  }

  /**
   * Le trajet complet d'une requête (KRN-02) : respond() fabrique la réponse,
   * send() l'écrit. Si l'écriture elle-même échoue (ex. un contrôleur a mis un
   * retour à la ligne dans un en-tête), rien n'est encore parti : on envoie une 500 à la place.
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

  /**
   * Les flux Server-Sent Events ouverts (BON-01). Un flux SSE ne se termine jamais tout seul :
   * sans cette liste, stop() attendrait sa fin pour toujours, et docker stop finirait par tuer le processus.
   */
  const eventStreams = new Set<EventStream>();

  /** Garde un flux SSE dans la liste tant qu'il est ouvert. */
  function track(body: unknown): void {
    if (!(body instanceof EventStream)) return;
    eventStreams.add(body);
    body.once("close", () => eventStreams.delete(body));
  }

  /** Les connexions WebSocket ouvertes : fermées proprement (1001) par stop(). */
  const connections = new Set<WebSocketConnection>();

  /** Lance le contrôleur WebSocket ; s'il plante, l'erreur est notée et la connexion fermée (1011). */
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
   * Une demande de connexion WebSocket (BON-02, § 4.2) : requête avec l'en-tête « Upgrade ».
   * Node ne la fait pas passer par handleRequest mais par l'événement « upgrade ».
   *
   * 1. trouver la route (404, 405 comme d'habitude), qui doit être une route websocket() (400 sinon) ;
   * 2. vérifier la poignée de main (400) ;
   * 3. passer les middlewares de la route et de ses groupes (ex. authenticate : 401) ;
   *    les globaux (journal, CORS, en-têtes de sécurité, compression…) sont faits pour des réponses HTTP ;
   * 4. au bout de la chaîne : envoyer le 101, ouvrir la connexion, lancer le contrôleur WebSocket.
   *
   * Toute erreur avant le 101 devient une vraie réponse HTTP au format d'erreur unique.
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
            // Taille maximale d'un message : la même que pour le corps d'une requête HTTP.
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

  // 4. Le serveur : chaque requête passe par handleRequest(), chaque demande WebSocket par handleUpgrade().
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    guard(socket);
    void handleUpgrade(req, socket, head);
  });

  /** Écoute sur l'adresse courante. Sans effet si le serveur écoute déjà. */
  function listen(): Promise<void> {
    if (server.listening) return Promise.resolve();
    return new Promise((resolve, reject) => {
      // Port déjà pris, adresse invalide… : start() échoue au lieu de planter le processus.
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        // Les signaux ne sont écoutés que pendant que le kernel tourne. off() d'abord :
        // après un halt() puis un start(), ils ne sont pas inscrits deux fois.
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
        process.once("SIGTERM", onSignal);
        process.once("SIGINT", onSignal);
        resolve();
      });
    });
  }

  /** Arrête d'écouter, laisse finir les requêtes en cours ; la base reste ouverte. */
  async function closeServer(): Promise<void> {
    // 1001 « le serveur s'en va » : chaque client WebSocket reçoit une fermeture propre.
    for (const connection of connections)
      connection.close(1001, "Server shutting down");
    if (!server.listening) return;
    // Les flux SSE d'abord : on les termine proprement (le client reçoit la fin de la réponse,
      // EventSource se reconnectera plus tard), et on attend que leur dernière ligne soit partie.
      const streams = [...eventStreams];
      for (const stream of streams) stream.close();
      await Promise.allSettled(streams.map((stream) => finished(stream)));
      // close() refuse les nouvelles connexions et attend la fin des requêtes en cours.
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Les connexions keep-alive inactives garderaient le serveur ouvert : on les ferme.
      server.closeIdleConnections();
    });
  }

  /** Arrête de prendre des requêtes, laisse finir celles en cours, puis ferme la base. */
  async function stop(): Promise<void> {
    // Un second Ctrl+C pendant l'arrêt n'est plus intercepté : il coupe tout de suite.
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    await closeServer();
    await db.close();
  }

  /**
   * SIGTERM (docker stop) ou SIGINT (Ctrl+C) : arrêt propre au lieu d'une coupure nette.
   * Une fois le serveur et la base fermés, plus rien ne tourne : le processus se termine seul.
   * Si la fermeture échoue, l'erreur remonte et Node s'arrête avec un code d'erreur.
   */
  function onSignal(signal: NodeJS.Signals): void {
    // Visible dans `docker compose logs api` : la preuve d'un arrêt propre (DEP-05).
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
      // Arrêté avant : on garde juste la nouvelle adresse pour le prochain start().
      if (wasListening) await listen();
    },

    status() {
      return { listening: server.listening, paused, port, host };
    },

    stop,
  };
}