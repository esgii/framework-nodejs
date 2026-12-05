import { STATUS_CODES, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { BadRequestError, HttpError } from "../http/errors.ts";
import type { Context, Controller, HttpResponse } from "../types.ts";
import type { WebSocketConnection } from "./connection.ts";
import { acceptKey } from "./frame.ts";

/**
 * Le contrôleur d'une route WebSocket : appelé une fois, juste après la poignée de main,
 * avec le contexte (params, user rempli par authenticate, db…) et la connexion ouverte.
 */
export type WebSocketHandler<P = Record<string, string>> = (
  ctx: Context<P>,
  socket: WebSocketConnection,
) => void | Promise<void>;

/** Même astuce que RouteController (types.ts) : accepte un WebSocketHandler<{ journeyId: string }>. */
type StoredHandler = {
  bivarianceHack(
    ctx: Context,
    socket: WebSocketConnection,
  ): void | Promise<void>;
}["bivarianceHack"];

/** Le contrôleur HTTP d'une route WebSocket → son contrôleur WebSocket. */
const handlers = new WeakMap<object, StoredHandler>();

/**
 * Transforme un contrôleur WebSocket en contrôleur de route ordinaire (BON-02, § 4.2) :
 *
 *   Route.get("/journeys/{journeyId}/live", websocket(({ params }, socket) => { ... }), {
 *       middleware: [authenticate(secret, { queryParam: "token" })],
 *   });
 *
 * La route vit dans le registre comme les autres : même groupes, mêmes noms, même versions,
 * mêmes middlewares. Le kernel reconnaît une demande de connexion WebSocket (en-tête Upgrade)
 * et retrouve le contrôleur WebSocket grâce à cette table.
 *
 * Une simple requête HTTP sur cette route (sans Upgrade) reçoit 426 Upgrade Required.
 */
export function websocket<
  P extends Record<string, string> = Record<string, string>,
>(handler: WebSocketHandler<P>): Controller<P> {
  const controller: Controller<P> = () => {
    throw new HttpError(
      426,
      "UPGRADE_REQUIRED",
      "This route only accepts WebSocket connections",
      [],
      {
        upgrade: "websocket",
      },
    );
  };
  handlers.set(controller, handler);
  return controller;
}

/** Le contrôleur WebSocket d'une route, ou undefined si c'est une route HTTP ordinaire. */
export function websocketHandler(
  controller: object,
): StoredHandler | undefined {
  return handlers.get(controller);
}

/**
 * Vérifie la demande de poignée de main (§ 4.2.1) et rend la clé du client.
 * 400 si ce n'est pas une demande WebSocket version 13 complète.
 */
export function handshakeKey(req: IncomingMessage): string {
  const key = req.headers["sec-websocket-key"];
  if (
    String(req.headers.upgrade).toLowerCase() !== "websocket" ||
    req.headers["sec-websocket-version"] !== "13" ||
    key === undefined
  ) {
    throw new BadRequestError("Invalid WebSocket handshake");
  }
  return key;
}

/** Accepte la connexion : « 101 Switching Protocols ». Après ces octets, on ne parle plus HTTP. */
export function writeHandshake(socket: Duplex, key: string): void {
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${acceptKey(key)}`,
      "",
      "",
    ].join("\r\n"),
  );
}

/**
 * Refuse la connexion avec une vraie réponse HTTP (401, 403, 404…), au format d'erreur unique,
 * puis ferme le TCP. Le socket n'est pas un ServerResponse : la réponse est écrite à la main.
 */
export function writeRefusal(socket: Duplex, response: HttpResponse): void {
  const body = JSON.stringify(response.body);
  const headers = {
    ...response.headers,
    "content-length": String(Buffer.byteLength(body)),
    connection: "close",
  };
  const lines = [
    `HTTP/1.1 ${response.status} ${String(STATUS_CODES[response.status])}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    body,
  ];
  socket.end(lines.join("\r\n"));
}

/**
 * Un socket remis par l'événement « upgrade » n'a plus d'écouteur « error » :
 * sans celui-ci, une coupure réseau ferait planter tout le processus.
 */
export function guard(socket: Duplex): void {
  socket.on("error", () => socket.destroy());
}
