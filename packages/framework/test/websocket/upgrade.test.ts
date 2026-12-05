import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { HttpError } from "../../src/http/errors.ts";
import { buildContext } from "../../src/http/context.ts";
import {
  guard,
  handshakeKey,
  websocket,
  websocketHandler,
  writeHandshake,
  writeRefusal,
} from "../../src/websocket/upgrade.ts";

/** Une demande de poignée de main, avec ces en-têtes. */
function request(headers: Record<string, string>): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  Object.assign(req.headers, headers);
  return req;
}

const VALID = {
  upgrade: "websocket",
  "sec-websocket-version": "13",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
};

/** Tout ce qui a été écrit dans le faux socket, en texte. */
function written(socket: PassThrough): string {
  const chunks: Buffer[] = [];
  let chunk: unknown;
  while ((chunk = socket.read()) !== null)
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

describe("websocket()", () => {
  it("une simple requête HTTP sur une route WebSocket reçoit 426 Upgrade Required", () => {
    const controller = websocket(() => {});
    try {
      void controller(buildContext(request({})));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      if (!(error instanceof HttpError)) return;
      expect(error.status).toBe(426);
      expect(error.headers).toEqual({ upgrade: "websocket" });
    }
  });

  it("websocketHandler retrouve le contrôleur WebSocket, et rien pour une route ordinaire", () => {
    const handler = (): void => {};
    const controller = websocket(handler);
    expect(websocketHandler(controller)).toBe(handler);
    expect(websocketHandler(() => {})).toBeUndefined();
  });
});

describe("handshakeKey", () => {
  it("rend la clé d'une demande valide (Upgrade sans tenir compte de la casse)", () => {
    expect(handshakeKey(request({ ...VALID, upgrade: "WebSocket" }))).toBe(
      VALID["sec-websocket-key"],
    );
  });

  it.each([
    ["autre protocole", { ...VALID, upgrade: "h2c" }],
    ["mauvaise version", { ...VALID, "sec-websocket-version": "8" }],
    ["sans clé", { upgrade: "websocket", "sec-websocket-version": "13" }],
  ])("400 : %s", (_label, headers) => {
    expect(() => handshakeKey(request(headers))).toThrow(
      "Invalid WebSocket handshake",
    );
  });
});

describe("réponses écrites à la main sur le socket", () => {
  it("writeHandshake envoie le 101 avec Sec-WebSocket-Accept", () => {
    const socket = new PassThrough();
    writeHandshake(socket, VALID["sec-websocket-key"]);
    expect(written(socket)).toBe(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n",
    );
  });

  it("writeRefusal envoie une vraie réponse HTTP au format d'erreur unique, puis ferme", () => {
    const socket = new PassThrough();
    const body = {
      error: { code: "UNAUTHORIZED", message: "No", details: [] },
    };
    writeRefusal(socket, {
      status: 401,
      headers: { "content-type": "application/json" },
      body,
    });

    const [head, payload] = written(socket).split("\r\n\r\n");
    expect(head?.split("\r\n")).toEqual([
      "HTTP/1.1 401 Unauthorized",
      "content-type: application/json",
      `content-length: ${Buffer.byteLength(JSON.stringify(body))}`,
      "connection: close",
    ]);
    expect(JSON.parse(payload ?? "")).toEqual(body);
    expect(socket.writableEnded).toBe(true);
  });

  it("guard : une erreur réseau détruit le socket au lieu de faire planter le processus", () => {
    const socket = new PassThrough();
    guard(socket);
    socket.emit("error", new Error("ECONNRESET"));
    expect(socket.destroyed).toBe(true);
  });
});
