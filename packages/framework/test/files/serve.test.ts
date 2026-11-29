// FIL-03 : renvoyer un fichier rangé, en flux, sans jamais sortir du répertoire de stockage.
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UploadsConfig } from "../../src/core/config.ts";
import { serveFile, serveUploads } from "../../src/files/serve.ts";
import { NotFoundError } from "../../src/http/errors.ts";
import { buildContext } from "../../src/http/context.ts";
import type { HttpResponse } from "../../src/types.ts";

let root: string;
let uploads: UploadsConfig;

// Arborescence de chaque test :
//   root/
//     secret.txt          ← hors du stockage : ne doit JAMAIS être servi
//     uploads2/x.txt      ← dossier voisin au nom qui commence pareil
//     uploads/            ← le répertoire de stockage
//       photo.png
//       notes.bin
//       sub/
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "carnet-serve-"));
  uploads = { dir: path.join(root, "uploads"), maxBytes: 1_000, allowedTypes: ["image/png"] };
  await mkdir(path.join(uploads.dir, "sub"), { recursive: true });
  await mkdir(path.join(root, "uploads2"));
  await writeFile(path.join(root, "secret.txt"), "top secret");
  await writeFile(path.join(root, "uploads2", "x.txt"), "voisin");
  await writeFile(path.join(uploads.dir, "photo.png"), "PNGDATA");
  await writeFile(path.join(uploads.dir, "notes.bin"), "abc");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Lit tout le flux d'une réponse, pour vérifier son contenu. */
async function readBodyOf(response: HttpResponse): Promise<string> {
  if (!(response.body instanceof Readable)) {
    throw new Error("La réponse devrait être un flux");
  }
  return text(response.body);
}

describe("FIL-03 · serveFile", () => {
  it("renvoie le fichier en flux, avec son type et sa taille", async () => {
    const response = await serveFile("photo.png", uploads);

    expect(response.status).toBe(200);
    expect(response.headers).toEqual({ "content-type": "image/png", "content-length": "7" });
    expect(await readBodyOf(response)).toBe("PNGDATA");
  });

  it("utilise application/octet-stream pour une extension inconnue", async () => {
    const response = await serveFile("notes.bin", uploads);

    expect(response.headers["content-type"]).toBe("application/octet-stream");
    await readBodyOf(response);
  });

  it.each([
    ["un fichier qui n'existe pas", "absent.png"],
    ["un dossier", "sub"],
    ["le répertoire de stockage lui-même", ""],
    ["un chemin qui remonte d'un dossier", "../secret.txt"],
    ["un chemin qui remonte puis redescend", "sub/../../secret.txt"],
    ["un chemin absolu", "/etc/passwd"],
    ["un dossier voisin au nom proche", "../uploads2/x.txt"],
    ["un octet nul", "photo.png\0.txt"],
  ])("répond 404 pour %s", async (_label, requested) => {
    await expect(serveFile(requested, uploads)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("FIL-03 · serveUploads", () => {
  /** Le contexte qu'aurait construit le routeur pour /uploads/{path*}. */
  function ctxFor(requested: string) {
    return { ...buildContext(new IncomingMessage(new Socket())), params: { path: requested } };
  }

  it("sert le fichier demandé dans le paramètre path de la route", async () => {
    const response = await serveUploads(uploads)(ctxFor("photo.png"));

    expect(await readBodyOf(response)).toBe("PNGDATA");
  });

  it("refuse un chemin forgé déjà décodé par le routeur (..%2F)", async () => {
    await expect(serveUploads(uploads)(ctxFor("../secret.txt"))).rejects.toBeInstanceOf(NotFoundError);
  });
});
