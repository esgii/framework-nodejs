import { STATUS_CODES, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { BadRequestError, HttpError } from "../http/errors.ts";
import type { Context, Controller, HttpResponse } from "../types.ts";
import type { WebSocketConnection } from "./connection.ts";
import { acceptKey } from "./frame.ts";

export type WebSocketHandler<P = Record<string, string>> = (
  ctx: Context<P>,
  socket: WebSocketConnection,
) => void | Promise<void>;

type StoredHandler = {
  bivarianceHack(
    ctx: Context,
    socket: WebSocketConnection,
  ): void | Promise<void>;
}["bivarianceHack"];

const handlers = new WeakMap<object, StoredHandler>();

/**
 * Transforme un contrôleur WebSocket en contrôleur de route ordinaire, reconnu par le kernel.
 * Utilisée par : liveJourney (apps/api/src/controllers/live.ts).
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

/**
 * Renvoie le contrôleur WebSocket d'une route, ou undefined pour une route HTTP ordinaire.
 * Utilisée par : handleUpgrade (core/kernel.ts).
 */
export function websocketHandler(
  controller: object,
): StoredHandler | undefined {
  return handlers.get(controller);
}

/**
 * Vérifie la demande de poignée de main WebSocket (400 sinon) et renvoie la clé du client.
 * Utilisée par : handleUpgrade (core/kernel.ts).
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

/**
 * Accepte la connexion en envoyant « 101 Switching Protocols ».
 * Utilisée par : handleUpgrade (core/kernel.ts).
 */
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
 * Refuse la connexion avec une vraie réponse HTTP d'erreur, puis ferme le TCP.
 * Utilisée par : handleUpgrade (core/kernel.ts).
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
 * Ajoute un écouteur « error » au socket, pour qu'une coupure réseau ne fasse pas planter le processus.
 * Utilisée par : l'événement « upgrade » du serveur dans createKernel (core/kernel.ts).
 */
export function guard(socket: Duplex): void {
  socket.on("error", () => socket.destroy());
}
