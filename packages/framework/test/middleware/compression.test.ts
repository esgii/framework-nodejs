import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildContext } from "../../src/http/context.js";
import { json, stream, text } from "../../src/http/response.js";
import { acceptsGzip, compression } from "../../src/middleware/compression.js";
import type { Context, HttpResponse, Next } from "../../src/types.js";

// contexte avec l'en-tête Accept-Encoding voulu (ou aucun)
function contextWith(acceptEncoding?: string): Context {
  const req = new IncomingMessage(new Socket());
  req.headers =
    acceptEncoding === undefined ? {} : { "accept-encoding": acceptEncoding };
  return buildContext(req);
}

// "suite de la chaîne" qui renvoie toujours la même réponse
function nextReturning(response: HttpResponse): Next {
  return async () => response;
}

// un corps JSON assez gros pour dépasser le seuil
const bigBody = {
  items: Array.from({ length: 200 }, (_, i) => ({
    id: i,
    title: `Carnet ${i}`,
  })),
};

describe("acceptsGzip", () => {
  it("refuse quand il n'y a pas d'en-tête", () => {
    expect(acceptsGzip(undefined)).toBe(false);
  });

  it("refuse quand gzip n'est pas dans la liste", () => {
    expect(acceptsGzip("br, deflate")).toBe(false);
  });

  it("accepte gzip seul ou au milieu d'une liste", () => {
    expect(acceptsGzip("gzip")).toBe(true);
    expect(acceptsGzip("deflate, gzip, br")).toBe(true);
  });

  it("ignore la casse et les espaces", () => {
    expect(acceptsGzip("deflate, GZIP ; q=0.5")).toBe(true);
  });

  it("refuse gzip;q=0 (refus explicite)", () => {
    expect(acceptsGzip("gzip;q=0")).toBe(false);
  });
});

describe("compression", () => {
  it("compresse une grosse réponse quand le client accepte gzip", async () => {
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(json(bigBody)),
    );

    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(Buffer.isBuffer(res.body)).toBe(true);
    // une fois décompressé, on retrouve exactement le JSON d'origine
    const body = res.body as Buffer;
    expect(gunzipSync(body).toString()).toBe(JSON.stringify(bigBody));
    expect(body.length).toBeLessThan(JSON.stringify(bigBody).length);
  });

  it("ne compresse pas si le client n'envoie pas Accept-Encoding, mais pose Vary", async () => {
    const original = json(bigBody);
    const res = await compression()(contextWith(), nextReturning(original));

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    expect(res.body).toBe(original.body);
  });

  it("ne compresse pas une réponse sous le seuil", async () => {
    const res = await compression(1024)(
      contextWith("gzip"),
      nextReturning(json({ ok: true })),
    );

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    expect(res.body).toEqual({ ok: true });
  });

  it("utilise un seuil de 1024 octets par défaut", async () => {
    const mw = compression();

    const under = await mw(
      contextWith("gzip"),
      nextReturning(text("a".repeat(1023))),
    );
    const exact = await mw(
      contextWith("gzip"),
      nextReturning(text("a".repeat(1024))),
    );

    expect(under.headers["content-encoding"]).toBeUndefined();
    expect(exact.headers["content-encoding"]).toBe("gzip");
  });

  it("ne recompresse pas une réponse qui a déjà un Content-Encoding", async () => {
    const original: HttpResponse = {
      status: 200,
      headers: { "content-type": "application/json", "content-encoding": "br" },
      body: bigBody,
    };
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(original),
    );

    expect(res.headers["content-encoding"]).toBe("br");
    expect(res.body).toBe(bigBody);
  });

  it("ne compresse pas un flux", async () => {
    const readable = Readable.from(["x".repeat(5000)]);
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(stream(readable, "text/plain")),
    );

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toBe(readable);
  });

  it("ajoute Accept-Encoding à un Vary déjà présent", async () => {
    const original = json(bigBody);
    original.headers["vary"] = "Origin";
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(original),
    );

    expect(res.headers["vary"]).toBe("Origin, Accept-Encoding");
  });

  it("pose le Content-Type JSON et retire Content-Length quand ils sont absents ou faux", async () => {
    const original: HttpResponse = {
      status: 200,
      headers: { "content-length": "9999" },
      body: bigBody,
    };
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(original),
    );

    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["content-length"]).toBeUndefined();
  });

  it("ne modifie pas les en-têtes de la réponse d'origine", async () => {
    const original = json(bigBody);
    await compression()(contextWith("gzip"), nextReturning(original));

    expect(original.headers).toEqual({
      "content-type": "application/json; charset=utf-8",
    });
  });

  it("garde le statut de la réponse", async () => {
    const res = await compression()(
      contextWith("gzip"),
      nextReturning(json(bigBody, 201)),
    );

    expect(res.status).toBe(201);
  });
});
