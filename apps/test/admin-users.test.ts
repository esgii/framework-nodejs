/** APP-15 : rôles et route réservée à l'admin (GET /v1/admin/users), à travers un vrai kernel et une vraie base. */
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

beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await database.reset();
  app = await startApp(database);
});
afterEach(async () => {
  await app.stop();
  vi.restoreAllMocks();
});

/** GET /v1/admin/users, avec ou sans jeton. */
function listUsers(token?: string, search = ""): Promise<Response> {
  const headers: Record<string, string> =
    token === undefined ? {} : { authorization: `Bearer ${token}` };
  return fetch(`${app.base}/v1/admin/users${search}`, { headers });
}

describe("APP-15 : route réservée à l'admin", () => {
  it("sans jeton → 401", async () => {
    const response = await listUsers();
    expect(response.status).toBe(401);
  });

  it("jeton invalide → 401", async () => {
    const response = await listUsers("pas-un-jeton");
    expect(response.status).toBe(401);
  });

  it("rôle user → 403 au format d'erreur unique", async () => {
    const lena = await createUser(database, "lena@example.com", "user");

    const response = await listUsers(lena.token);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: expect.any(String), message: expect.any(String) },
    });
  });

  it("rôle admin → 200 avec la liste des comptes, sans aucun hash de mot de passe", async () => {
    const admin = await createUser(database, "admin@example.com", "admin");
    const lena = await createUser(database, "lena@example.com", "user");

    const response = await listUsers(admin.token);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      items: [
        {
          id: admin.id,
          email: "admin@example.com",
          displayName: "Test",
          role: "admin",
        },
        {
          id: lena.id,
          email: "lena@example.com",
          displayName: "Test",
          role: "user",
        },
      ],
      total: 2,
      size: 20,
      offset: 0,
    });
    expect(JSON.stringify(body)).not.toContain("hash");
  });

  it("pagine : size et offset, avec le total", async () => {
    const admin = await createUser(database, "admin@example.com", "admin");
    await createUser(database, "a@example.com");
    await createUser(database, "b@example.com");

    const response = await listUsers(admin.token, "?size=1&offset=1");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ email: "a@example.com" }],
      total: 3,
      size: 1,
      offset: 1,
    });
  });

  it("ramène une taille trop grande au maximum au lieu de la refuser (§ 3.4)", async () => {
    const admin = await createUser(database, "admin@example.com", "admin");

    const response = await listUsers(admin.token, "?size=1000");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ size: 50 });
  });

  it("refuse une pagination illisible : 422", async () => {
    const admin = await createUser(database, "admin@example.com", "admin");

    const response = await listUsers(admin.token, "?size=abc");

    expect(response.status).toBe(422);
  });
});
