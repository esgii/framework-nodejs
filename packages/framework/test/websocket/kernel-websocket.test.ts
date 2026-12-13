/** BON-02 : les routes WebSocket à travers un vrai kernel, avec le client WebSocket intégré à Node. */
import { createServer } from "node:http";
import { connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameworkConfig } from "../../src/core/config.js";
import { createKernel, type Kernel } from "../../src/core/kernel.js";
import { json } from "../../src/http/response.js";
import { authenticate } from "../../src/middleware/auth.js";
import { Route } from "../../src/router/route.js";
import { signToken } from "../../src/security/token.js";
import { createRooms } from "../../src/websocket/rooms.js";
import { websocket } from "../../src/websocket/upgrade.js";

const SECRET = "x".repeat(32);

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (address === null || typeof address === "string")
    throw new Error("pas de port");
  return address.port;
}

function config(port: number): FrameworkConfig {
  return {
    env: "production",
    server: { host: "127.0.0.1", port, bodyLimitBytes: 100 },
    database: { url: "postgres://postgres:test@localhost:5432/test" },
    auth: { jwtSecret: SECRET, jwtTtlSeconds: 3600, bcryptCost: 4 },
    cors: { enabled: false, origins: [] },
    uploads: { dir: "uploads", maxBytes: 1000, allowedTypes: ["image/png"] },
    securityHeaders: {},
    rateLimit: { max: 100, windowMs: 60_000 },
    compression: { thresholdBytes: 1024 },
    api: { defaultVersion: "v1" },
  };
}

const kernels: Kernel[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
  vi.restoreAllMocks();
});

/** Déclare les routes de test, démarre un kernel, rend le port. */
async function boot(): Promise<number> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const rooms = createRooms();
  // Une discussion : chaque message est renvoyé à toute la room, préfixé par l'id du jeton.
  Route.get(
    "/rooms/{room}",
    websocket<{ room: string }>(({ params, user }, socket) => {
      rooms.join(params.room, socket);
      socket.onMessage((text) => {
        if (text === "boom") throw new Error("boom");
        rooms.broadcast(params.room, `${String(user?.id)}:${text}`);
      });
    }),
    { middleware: [authenticate(SECRET, { queryParam: "token" })] },
  );
  // Un contrôleur WebSocket qui plante dès l'ouverture.
  Route.get(
    "/broken",
    websocket(() => {
      throw new Error("broken");
    }),
  );
  Route.get("/plain", () => json({ ok: true }));

  const port = await freePort();
  const kernel = createKernel(config(port));
  kernels.push(kernel);
  await kernel.start();
  return port;
}

const TOKEN = signToken({ sub: 7, role: "user" }, SECRET, 3600);

/** Ouvre une connexion WebSocket ; rend le client et la liste des messages reçus. */
function open(url: string): Promise<{ socket: WebSocket; messages: string[] }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    const messages: string[] = [];
    socket.addEventListener("message", (event) =>
      messages.push(String(event.data)),
    );
    socket.addEventListener("open", () => resolve({ socket, messages }));
    socket.addEventListener("error", () =>
      reject(new Error("connexion refusée")),
    );
  });
}

/** Le code de fermeture que le client finira par recevoir. */
function closed(socket: WebSocket): Promise<number> {
  return new Promise((resolve) =>
    socket.addEventListener("close", (event) => resolve(event.code)),
  );
}

/** Envoie une demande brute sur TCP et rend tout ce que le serveur répond. */
function raw(port: number, request: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request));
    let response = "";
    socket.on("data", (chunk: Buffer) => (response += chunk.toString()));
    socket.on("close", () => resolve(response));
  });
}

function handshake(path: string, extra = ""): string {
  return (
    `GET ${path} HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`
  );
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("BON-02 : WebSocket dans le kernel", () => {
  it("deux clients de la même room reçoivent chaque message (rooms, diffusion)", async () => {
    const port = await boot();
    const url = `ws://127.0.0.1:${port}/v1/rooms/lisbonne?token=${TOKEN}`;
    const a = await open(url);
    const b = await open(url);

    a.socket.send("bonjour");
    await wait(50);

    expect(a.messages).toEqual(["7:bonjour"]);
    expect(b.messages).toEqual(["7:bonjour"]);
  });

  it("sans jeton : 401 au format d'erreur unique, avant toute connexion", async () => {
    const port = await boot();
    const response = await raw(port, handshake("/v1/rooms/lisbonne"));
    const [head, body] = response.split("\r\n\r\n");
    expect(head?.split("\r\n")[0]).toBe("HTTP/1.1 401 Unauthorized");
    expect(JSON.parse(body ?? "")).toMatchObject({
      error: { code: "UNAUTHORIZED" },
    });
  });

  it("route inconnue : 404", async () => {
    const port = await boot();
    expect(await raw(port, handshake("/v1/nope"))).toMatch(/^HTTP\/1\.1 404 /);
  });

  it("route HTTP ordinaire : 400, elle n'accepte pas WebSocket", async () => {
    const port = await boot();
    expect(await raw(port, handshake("/v1/plain"))).toMatch(/^HTTP\/1\.1 400 /);
  });

  it("poignée de main invalide (mauvaise version) : 400", async () => {
    const port = await boot();
    const request = handshake(`/v1/rooms/a?token=${TOKEN}`).replace(
      "Version: 13",
      "Version: 8",
    );
    expect(await raw(port, request)).toMatch(/^HTTP\/1\.1 400 /);
  });

  it("simple requête HTTP sur une route WebSocket : 426", async () => {
    const port = await boot();
    const response = await fetch(
      `http://127.0.0.1:${port}/v1/rooms/a?token=${TOKEN}`,
    );
    expect(response.status).toBe(426);
  });

  it("un écouteur qui plante ferme la connexion avec 1011", async () => {
    const port = await boot();
    const { socket } = await open(
      `ws://127.0.0.1:${port}/v1/rooms/a?token=${TOKEN}`,
    );
    const code = closed(socket);
    socket.send("boom");
    expect(await code).toBe(1011);
  });

  it("un contrôleur WebSocket qui plante ferme la connexion avec 1011", async () => {
    const port = await boot();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/broken`);
    sockets.push(socket);
    expect(await closed(socket)).toBe(1011);
  });

  it("message trop gros (au-delà de bodyLimitBytes) : 1009", async () => {
    const port = await boot();
    const { socket } = await open(
      `ws://127.0.0.1:${port}/v1/rooms/a?token=${TOKEN}`,
    );
    const code = closed(socket);
    socket.send("x".repeat(500));
    expect(await code).toBe(1009);
  });

  it("l'arrêt du kernel ferme proprement chaque connexion avec 1001", async () => {
    const port = await boot();
    const { socket } = await open(
      `ws://127.0.0.1:${port}/v1/rooms/a?token=${TOKEN}`,
    );
    const code = closed(socket);
    await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
    expect(await code).toBe(1001);
  });
});
