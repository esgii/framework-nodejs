/**
 * FIL-04 · le téléversement de bout en bout, à travers un vrai serveur HTTP.
 *
 * Les autres tests vérifient chaque pièce seule (multipart, storage, serve, validate).
 * Ici, de vraies requêtes passent par le même trajet que dans le kernel (A4) :
 * routeur → lecture du corps → validation → contrôleur → gestionnaire d'erreurs → envoi.
 * Le kernel n'existant pas encore, startServer assemble ces pièces lui-même.
 *
 * Isolation (QA-01, § 2.10) : chaque test a son propre dossier temporaire (stockage
 * + un faux secret à côté), son propre serveur sur un port libre (port 0), et les
 * deux sont supprimés à la fin. Le registre de routes est vidé par test/setup.ts.
 */
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UploadsConfig } from "../../src/core/config.ts";
import { withErrorHandling } from "../../src/core/pipeline.ts";
import { saveUpload } from "../../src/files/storage.ts";
import { serveUploads } from "../../src/files/serve.ts";
import { readBody } from "../../src/http/body.ts";
import { buildContext, parseTarget } from "../../src/http/context.ts";
import { toErrorResponse } from "../../src/http/error-handler.ts";
import { BadRequestError } from "../../src/http/errors.ts";
import { readMultipart } from "../../src/http/multipart.ts";
import { created } from "../../src/http/response.ts";
import { send } from "../../src/http/send.ts";
import { validateAndRun } from "../../src/http/validate.ts";
import { getRoutes } from "../../src/router/registry.ts";
import { createResolver } from "../../src/router/resolve.ts";
import { Route } from "../../src/router/route.ts";
import { url } from "../../src/router/url.ts";
import { v } from "../../src/validation/index.ts";

let root: string;
let uploads: UploadsConfig;
let server: Server;
let base: string;

/** Déclare les routes de test et démarre un serveur, comme le fera le kernel. */
async function startServer(): Promise<void> {
  // Envoi : lire le formulaire (FIL-01), ranger le fichier (FIL-02).
  Route.post("/uploads", async ({ req }) => {
    const form = await readMultipart(req, uploads.maxBytes + 10_000);
    const file = form.files[0];
    if (file === undefined) throw new BadRequestError("No file");
    const stored = await saveUpload(file, uploads);
    const location = url("uploads.show", { path: stored.name });
    return created({ ...stored, url: location }, location);
  });
  // Lecture : renvoyer le fichier en flux (FIL-03).
  Route.get("/uploads/{path*}", serveUploads(uploads)).name("uploads.show");
  // Écriture validée (VAL-07).
  Route.post("/journeys", ({ body }) => created(body), {
    body: v.object({ title: v.string({ min: 1 }) }),
  });

  Route.freeze("v1");
  const resolver = createResolver(getRoutes());
  const handle = withErrorHandling(
    async (req: IncomingMessage) => {
      const { path: target } = parseTarget(req.url);
      const match = resolver.resolve(req.method ?? "GET", target);
      const body = await readBody(req, 10_000);
      const ctx = buildContext(req, match.resolved, match.params, false, body);
      return validateAndRun(match.route.schemas, match.route.controller)(ctx);
    },
    (error) => toErrorResponse(error, "development", () => {}),
  );

  server = createServer(async (req, res) => {
    await send(res, await handle(req));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Server not listening");
  base = `http://127.0.0.1:${address.port}`;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "carnet-e2e-"));
  uploads = { dir: path.join(root, "uploads"), maxBytes: 1_000, allowedTypes: ["image/png"] };
  // Un faux secret, juste à côté du stockage : il ne doit jamais sortir.
  await writeFile(path.join(root, "secret.txt"), "top secret");
  await startServer();
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);

/** Envoie un formulaire avec un fichier, comme un navigateur. */
function uploadFile(content: Uint8Array<ArrayBuffer>, type: string, filename = "colisee.png"): Promise<Response> {
  const form = new FormData();
  form.append("title", "Rome");
  form.append("photo", new Blob([content], { type }), filename);
  return fetch(`${base}/v1/uploads`, { method: "POST", body: form });
}

/**
 * Envoie une requête avec un chemin brut, sans que le client ne le nettoie.
 * fetch appliquerait lui-même les « .. » avant d'envoyer : un attaquant, lui, ne le fait pas.
 */
function rawGet(rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}/`, { path: rawPath }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("FIL-04 · téléversement de bout en bout", () => {
  it("envoie un fichier puis le relit à l'identique", async () => {
    const sent = await uploadFile(PNG, "image/png");
    expect(sent.status).toBe(201);
    const stored: { name: string; url: string } = await sent.json();
    expect(stored.url).toBe(`/v1/uploads/${stored.name}`);
    expect(sent.headers.get("location")).toBe(stored.url);

    const read = await fetch(`${base}${stored.url}`);

    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(PNG);
  });

  it("range le fichier sous un nom généré, jamais celui du client", async () => {
    const sent = await uploadFile(PNG, "image/png", "../../evil.png");
    const { name }: { name: string } = await sent.json();

    expect(name).not.toContain("evil");
    expect(await readdir(root)).toEqual(expect.arrayContaining(["secret.txt", "uploads"]));
    expect(await readdir(root)).toHaveLength(2);
  });

  it("refuse un type non autorisé (415) sans rien écrire", async () => {
    const sent = await uploadFile(new TextEncoder().encode("<script>"), "text/html");

    expect(sent.status).toBe(415);
    expect(await readdir(root)).toEqual(["secret.txt"]);
  });

  it("refuse un fichier trop gros (413) sans rien écrire", async () => {
    const sent = await uploadFile(new Uint8Array(1_001), "image/png");

    expect(sent.status).toBe(413);
    expect(await readdir(root)).toEqual(["secret.txt"]);
  });
});

describe("FIL-04 · refus d'un chemin forgé", () => {
  it.each([
    ["des / encodés (%2F)", "/v1/uploads/..%2Fsecret.txt"],
    ["un détour par un sous-dossier", "/v1/uploads/photos%2F..%2F..%2Fsecret.txt"],
    // Celui-ci est déjà nettoyé par parseTarget (objet URL) : il ne touche même pas la route.
    ["des .. dans le chemin brut", "/v1/uploads/../../secret.txt"],
    ["un chemin absolu encodé", "/v1/uploads/%2Fetc%2Fpasswd"],
  ])("ne sert jamais le secret : %s", async (_label, rawPath) => {
    const res = await rawGet(rawPath);

    expect(res.status).toBe(404);
    expect(res.body).not.toContain("top secret");
  });
});

describe("FIL-04 · VAL-07 à travers le serveur", () => {
  it("répond 422 détaillée pour un corps invalide", async () => {
    const res = await fetch(`${base}/v1/journeys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "" }),
    });

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { details: [{ field: "title" }] } });
  });

  it("donne au contrôleur le corps nettoyé", async () => {
    const res = await fetch(`${base}/v1/journeys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Rome", authorId: "pirate" }),
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ title: "Rome" });
  });
});
