// FIL-02 : ranger un fichier reçu dans le répertoire de stockage.
// Chaque test a son propre dossier temporaire, supprimé à la fin (QA-01, FIL-04).
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UploadsConfig } from "../../src/core/config.ts";
import { saveUpload } from "../../src/files/storage.ts";
import { PayloadTooLargeError, UnsupportedMediaTypeError } from "../../src/http/errors.ts";
import type { UploadedFile } from "../../src/http/multipart.ts";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

let root: string;
let uploads: UploadsConfig;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "carnet-uploads-"));
  uploads = { dir: path.join(root, "uploads"), maxBytes: 10, allowedTypes: ["image/png", "image/jpeg"] };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Un fichier reçu, comme le rend readMultipart. */
function upload(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return {
    field: "photo",
    filename: "colisee.png",
    contentType: "image/png",
    data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    ...overrides,
  };
}

describe("FIL-02 · saveUpload", () => {
  it("écrit le fichier dans le répertoire de stockage, octet pour octet", async () => {
    const file = upload();

    const stored = await saveUpload(file, uploads);

    expect(await readFile(path.join(uploads.dir, stored.name))).toEqual(file.data);
    expect(stored).toEqual({ name: stored.name, contentType: "image/png", size: 4 });
  });

  it("génère un nom aléatoire avec l'extension du type", async () => {
    const png = await saveUpload(upload(), uploads);
    const jpg = await saveUpload(upload({ contentType: "image/jpeg", filename: "a.png" }), uploads);

    expect(png.name).toMatch(new RegExp(`^${UUID}\\.png$`));
    expect(jpg.name).toMatch(new RegExp(`^${UUID}\\.jpg$`));
  });

  it("ne réutilise jamais le nom envoyé par le client", async () => {
    const stored = await saveUpload(upload({ filename: "../../evil.png" }), uploads);

    expect(stored.name).not.toContain("evil");
    expect(await readdir(uploads.dir)).toEqual([stored.name]);
    expect(await readdir(root)).toEqual(["uploads"]);
  });

  it("donne deux noms différents à deux fichiers du même nom", async () => {
    const a = await saveUpload(upload(), uploads);
    const b = await saveUpload(upload(), uploads);

    expect(a.name).not.toBe(b.name);
    expect(await readdir(uploads.dir)).toHaveLength(2);
  });

  it("crée le répertoire de stockage s'il n'existe pas", async () => {
    uploads = { ...uploads, dir: path.join(root, "a", "b") };

    const stored = await saveUpload(upload(), uploads);

    expect((await stat(path.join(uploads.dir, stored.name))).isFile()).toBe(true);
  });

  it("compare le type sans tenir compte de la casse ni des paramètres", async () => {
    const stored = await saveUpload(upload({ contentType: "Image/PNG; foo=bar" }), uploads);

    expect(stored.contentType).toBe("image/png");
    expect(stored.name).toMatch(/\.png$/);
  });

  it("utilise .bin pour un type autorisé dont l'extension est inconnue", async () => {
    uploads = { ...uploads, allowedTypes: ["application/x-carnet"] };

    const stored = await saveUpload(upload({ contentType: "application/x-carnet" }), uploads);

    expect(stored.name).toMatch(new RegExp(`^${UUID}\\.bin$`));
  });

  it("refuse un type non autorisé avec une 415, sans rien écrire", async () => {
    const promise = saveUpload(upload({ contentType: "text/html", filename: "page.png" }), uploads);

    await expect(promise).rejects.toBeInstanceOf(UnsupportedMediaTypeError);
    expect(await readdir(root)).toEqual([]);
  });

  it("accepte un fichier d'exactement la taille maximale", async () => {
    const stored = await saveUpload(upload({ data: Buffer.alloc(10) }), uploads);

    expect(stored.size).toBe(10);
  });

  it("refuse un fichier trop gros avec une 413, sans rien écrire", async () => {
    const promise = saveUpload(upload({ data: Buffer.alloc(11) }), uploads);

    await expect(promise).rejects.toBeInstanceOf(PayloadTooLargeError);
    expect(await readdir(root)).toEqual([]);
  });
});
