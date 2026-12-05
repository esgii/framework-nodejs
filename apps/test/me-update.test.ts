/** APP-13 : modifier le profil (PATCH /v1/me) et l'avatar (PUT /v1/me/avatar), à travers un vrai kernel et une vraie base. */
import { readdir } from "node:fs/promises";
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

/** Les octets d'un PNG minuscule : seuls le type annoncé et la taille comptent pour le stockage. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const PNG = new Blob([PNG_BYTES], { type: "image/png" });

/** PATCH /v1/me en JSON, avec ou sans jeton. */
function patchMe(body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
  return fetch(`${app.base}/v1/me`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

/** PUT /v1/me/avatar en multipart, avec ou sans jeton. */
function putAvatar(form: FormData, token?: string): Promise<Response> {
  const headers: Record<string, string> =
    token === undefined ? {} : { authorization: `Bearer ${token}` };
  return fetch(`${app.base}/v1/me/avatar`, {
    method: "PUT",
    headers,
    body: form,
  });
}

/** Un formulaire avec un fichier dans le champ « avatar ». */
function avatarForm(file: Blob = PNG): FormData {
  const data = new FormData();
  data.append("avatar", file, "../../etc/passwd.png");
  return data;
}

/** La ligne users du compte, pour vérifier ce qui a été (ou non) écrit. */
async function userRow(
  id: number,
): Promise<Record<string, unknown> | undefined> {
  return (await database.sql.query("SELECT * FROM users WHERE id = $1", [id]))
    .rows[0];
}

describe("APP-13 : PATCH /me change le nom affiché", () => {
  it("change le nom : 200, même forme que GET /me", async () => {
    const lena = await createUser(database);

    const response = await patchMe({ displayName: "  Léna  " }, lena.token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: lena.id,
      email: "lena@example.com",
      displayName: "Léna",
      role: "user",
      avatarUrl: null,
    });
    expect(await userRow(lena.id)).toMatchObject({ display_name: "Léna" });
  });

  it("ignore un role envoyé dans le corps : on ne devient pas admin soi-même", async () => {
    const lena = await createUser(database);

    const response = await patchMe(
      { displayName: "Léna", role: "admin" },
      lena.token,
    );

    expect(response.status).toBe(200);
    expect(await userRow(lena.id)).toMatchObject({ role: "user" });
  });

  it("refuse un nom vide : 422 avec le champ en cause", async () => {
    const lena = await createUser(database);

    const response = await patchMe({ displayName: "   " }, lena.token);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { details: [{ field: "displayName" }] },
    });
    expect(await userRow(lena.id)).toMatchObject({ display_name: "Test" });
  });

  it("refuse sans jeton : 401", async () => {
    const response = await patchMe({ displayName: "Léna" });
    expect(response.status).toBe(401);
  });
});

describe("APP-13 : PUT /me/avatar envoie l'image de profil", () => {
  it("range l'image sous un nom généré, puis elle s'affiche à l'URL renvoyée", async () => {
    const lena = await createUser(database);

    const response = await putAvatar(avatarForm(), lena.token);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ id: lena.id });

    // Nom généré par le serveur, jamais celui du client.
    const files = await readdir(app.uploadsDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(body).toMatchObject({ avatarUrl: `/v1/files/${files[0]}` });
    expect(await userRow(lena.id)).toMatchObject({ avatar_path: files[0] });

    // L'avatar « s'affiche ensuite » : la route renvoie les mêmes octets, avec le bon type.
    const image = await fetch(`${app.base}/v1/users/${lena.id}/avatar`);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it("remplace l'avatar précédent", async () => {
    const lena = await createUser(database);
    await putAvatar(avatarForm(), lena.token);
    const first = (await userRow(lena.id))?.["avatar_path"];

    const response = await putAvatar(
      avatarForm(new Blob([PNG_BYTES], { type: "image/jpeg" })),
      lena.token,
    );

    expect(response.status).toBe(200);
    const second = (await userRow(lena.id))?.["avatar_path"];
    expect(second).not.toBe(first);
    expect(second).toMatch(/\.jpg$/);
  });

  it("refuse un formulaire sans fichier avatar : 422", async () => {
    const lena = await createUser(database);
    const response = await putAvatar(new FormData(), lena.token);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { details: [{ field: "avatar", code: "required" }] },
    });
  });

  it("refuse deux fichiers avatar : 400", async () => {
    const lena = await createUser(database);
    const data = avatarForm();
    data.append("avatar", PNG, "b.png");

    const response = await putAvatar(data, lena.token);

    expect(response.status).toBe(400);
    expect(await readdir(app.uploadsDir)).toHaveLength(0);
  });

  it("refuse un type non autorisé : 415, rien sur le disque ni en base", async () => {
    const lena = await createUser(database);
    const gif = new Blob([new Uint8Array([0x47, 0x49, 0x46])], {
      type: "image/gif",
    });

    const response = await putAvatar(avatarForm(gif), lena.token);

    expect(response.status).toBe(415);
    expect(await readdir(app.uploadsDir)).toHaveLength(0);
    expect(await userRow(lena.id)).toMatchObject({ avatar_path: null });
  });

  it("refuse une image trop grosse : 413", async () => {
    const lena = await createUser(database);
    // La config de test limite les fichiers à 1000 octets.
    const big = new Blob([new Uint8Array(2000)], { type: "image/png" });

    const response = await putAvatar(avatarForm(big), lena.token);

    expect(response.status).toBe(413);
    expect(await userRow(lena.id)).toMatchObject({ avatar_path: null });
  });

  it("refuse sans jeton : 401", async () => {
    const response = await putAvatar(avatarForm());
    expect(response.status).toBe(401);
  });
});

describe("GET /users/{userId}/avatar", () => {
  it("404 pour un compte sans avatar, un compte inconnu ou un identifiant illisible", async () => {
    const lena = await createUser(database);

    for (const userId of [String(lena.id), "999", "abc"]) {
      const response = await fetch(`${app.base}/v1/users/${userId}/avatar`);
      expect(response.status).toBe(404);
    }
  });
});
