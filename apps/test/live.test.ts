/** BON-02 : discussion en direct sur un carnet (ws://…/v1/journeys/{journeyId}/live), vrai kernel et vraie base. */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  createUser,
  startApp,
  type TestApp,
  type TestDatabase,
} from "./support/app.js";

let database: TestDatabase;
let app: TestApp;
const sockets: WebSocket[] = [];

beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await database.reset();
  app = await startApp(database);
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await app.stop();
  vi.restoreAllMocks();
});

/** Un carnet de `authorId`, public ou privé ; rend son id. */
async function journey(
  authorId: number,
  visibility: "public" | "private",
): Promise<number> {
  const { rows } = await database.sql.query<{ id: number }>(
    "INSERT INTO journeys (author_id, title, visibility) VALUES ($1, 'Lisbonne', $2) RETURNING id",
    [authorId, visibility],
  );
  return rows[0]?.id ?? 0;
}

/** L'adresse WebSocket du direct d'un carnet, avec ou sans jeton. */
function liveUrl(journeyId: number | string, token?: string): string {
  const query = token === undefined ? "" : `?token=${token}`;
  return `${app.base.replace("http", "ws")}/v1/journeys/${journeyId}/live${query}`;
}

interface Client {
  readonly socket: WebSocket;
  /** Les messages reçus, déjà lus en JSON. */
  readonly messages: unknown[];
}

/** Ouvre une connexion ; rejette si le serveur refuse la poignée de main. */
function open(url: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    const messages: unknown[] = [];
    socket.addEventListener("message", (event) => {
      const value: unknown = JSON.parse(String(event.data));
      messages.push(value);
    });
    socket.addEventListener("open", () => resolve({ socket, messages }));
    socket.addEventListener("error", () =>
      reject(new Error("connexion refusée")),
    );
  });
}

const wait = (ms = 100): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("BON-02 : direct sur un carnet", () => {
  it("deux lecteurs d'un carnet public : présence, puis chaque message arrive chez les deux", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const journeyId = await journey(lena.id, "public");

    const a = await open(liveUrl(journeyId, lena.token));
    await wait();
    const b = await open(liveUrl(journeyId, bob.token));
    await wait();
    a.socket.send(JSON.stringify({ text: "  Superbe photo !  " }));
    await wait();

    expect(a.messages).toMatchObject([
      { type: "presence", readers: 1 },
      { type: "presence", readers: 2 },
      {
        type: "message",
        author: { id: lena.id, displayName: "Test" },
        text: "Superbe photo !",
      },
    ]);
    expect(b.messages).toMatchObject([
      { type: "presence", readers: 2 },
      { type: "message", author: { id: lena.id }, text: "Superbe photo !" },
    ]);
  });

  it("un départ met à jour le nombre de lecteurs chez les autres", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const journeyId = await journey(lena.id, "public");
    const a = await open(liveUrl(journeyId, lena.token));
    const b = await open(liveUrl(journeyId, bob.token));
    await wait();

    b.socket.close();
    await wait();

    expect(a.messages.at(-1)).toEqual({ type: "presence", readers: 1 });
  });

  it("message invalide : erreur pour l'expéditeur seulement, rien n'est diffusé", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const journeyId = await journey(lena.id, "public");
    const a = await open(liveUrl(journeyId, lena.token));
    const b = await open(liveUrl(journeyId, bob.token));
    await wait();
    const before = b.messages.length;

    a.socket.send(JSON.stringify({ text: "   " }));
    a.socket.send("pas du JSON");
    await wait();

    expect(a.messages.slice(-2)).toMatchObject([
      { type: "error", error: { code: "VALIDATION_FAILED" } },
      { type: "error", error: { code: "VALIDATION_FAILED" } },
    ]);
    expect(b.messages).toHaveLength(before);
  });

  it("la propriétaire peut ouvrir le direct de son carnet privé", async () => {
    const lena = await createUser(database, "lena@example.com");
    const journeyId = await journey(lena.id, "private");

    const a = await open(liveUrl(journeyId, lena.token));
    await wait();

    expect(a.messages).toEqual([{ type: "presence", readers: 1 }]);
  });

  it("refusé avant la connexion : sans jeton, carnet privé d'une autre personne, carnet inexistant", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const privateJourney = await journey(lena.id, "private");

    await expect(open(liveUrl(privateJourney))).rejects.toThrow(
      "connexion refusée",
    );
    await expect(open(liveUrl(privateJourney, bob.token))).rejects.toThrow(
      "connexion refusée",
    );
    await expect(open(liveUrl(999, bob.token))).rejects.toThrow(
      "connexion refusée",
    );
    await expect(open(liveUrl("abc", bob.token))).rejects.toThrow(
      "connexion refusée",
    );
  });

  it("carnet privé d'une autre personne : 404 au format d'erreur unique, comme un carnet inexistant", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const privateJourney = await journey(lena.id, "private");

    // Une simple requête HTTP passe par les mêmes middlewares : on y lit la réponse.
    const response = await fetch(
      `${app.base}/v1/journeys/${privateJourney}/live?token=${bob.token}`,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
  });

  it("le carnet public d'une autre personne, sans être WebSocket : 426 Upgrade Required", async () => {
    const lena = await createUser(database, "lena@example.com");
    const bob = await createUser(database, "bob@example.com");
    const journeyId = await journey(lena.id, "public");

    const response = await fetch(
      `${app.base}/v1/journeys/${journeyId}/live?token=${bob.token}`,
    );

    expect(response.status).toBe(426);
  });
});
