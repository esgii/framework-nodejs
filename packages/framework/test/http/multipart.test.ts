// FIL-01 : lire un corps multipart/form-data sans bibliothèque externe.
//
// Forme d'un corps multipart (chaque fin de ligne est \r\n) :
//
//   --BOUNDARY
//   Content-Disposition: form-data; name="title"
//
//   Rome
//   --BOUNDARY
//   Content-Disposition: form-data; name="photo"; filename="colisee.png"
//   Content-Type: image/png
//
//   <octets du fichier>
//   --BOUNDARY--
import { IncomingMessage, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  BadRequestError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
} from "../../src/http/errors.ts";
import { getBoundary, parseMultipart, readMultipart } from "../../src/http/multipart.ts";

const BOUNDARY = "----carnet42";
const CRLF = "\r\n";

/** Une partie à mettre dans le corps de test. */
interface TestPart {
  headers: string[];
  content: string | Buffer;
}

/** Fabrique un corps multipart, comme le ferait un navigateur. */
function multipart(parts: TestPart[], boundary = BOUNDARY): Buffer {
  const pieces: Buffer[] = [];
  for (const part of parts) {
    pieces.push(Buffer.from(`--${boundary}${CRLF}${part.headers.join(CRLF)}${CRLF}${CRLF}`));
    pieces.push(Buffer.isBuffer(part.content) ? part.content : Buffer.from(part.content));
    pieces.push(Buffer.from(CRLF));
  }
  pieces.push(Buffer.from(`--${boundary}--${CRLF}`));
  return Buffer.concat(pieces);
}

const titleField: TestPart = {
  headers: ['Content-Disposition: form-data; name="title"'],
  content: "Rome",
};

/** Quelques octets d'une vraie image PNG, dont \r\n et des octets non UTF-8. */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);

const photoFile: TestPart = {
  headers: [
    'Content-Disposition: form-data; name="photo"; filename="colisee.png"',
    "Content-Type: image/png",
  ],
  content: PNG_BYTES,
};

/** Une fausse requête qui envoie les morceaux donnés, puis se termine. */
function fakeRequest(headers: IncomingHttpHeaders, chunks: Buffer[]): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  req.headers = headers;
  for (const chunk of chunks) req.push(chunk);
  req.push(null);
  return req;
}

describe("FIL-01 · getBoundary", () => {
  it("lit la frontière dans l'en-tête Content-Type", () => {
    expect(getBoundary(`multipart/form-data; boundary=${BOUNDARY}`)).toBe(BOUNDARY);
  });

  it("accepte une frontière entre guillemets et des majuscules", () => {
    expect(getBoundary('Multipart/Form-Data; charset=utf-8; boundary="a b;c"')).toBe("a b;c");
  });

  it.each([
    ["pas d'en-tête", undefined],
    ["un autre type", "application/json"],
    ["multipart sans frontière", "multipart/form-data"],
    ["une frontière vide", "multipart/form-data; boundary="],
  ])("renvoie null pour %s", (_label, header) => {
    expect(getBoundary(header)).toBeNull();
  });
});

describe("FIL-01 · parseMultipart", () => {
  it("sépare un champ texte et un fichier", () => {
    const result = parseMultipart(multipart([titleField, photoFile]), BOUNDARY);

    expect(result.fields).toEqual({ title: "Rome" });
    expect(result.files).toEqual([
      { field: "photo", filename: "colisee.png", contentType: "image/png", data: PNG_BYTES },
    ]);
  });

  it("garde les octets du fichier intacts, même ceux qui ressemblent à une fin de ligne", () => {
    const { files } = parseMultipart(multipart([photoFile]), BOUNDARY);

    expect(files[0]?.data.equals(PNG_BYTES)).toBe(true);
  });

  it("lit les champs texte en UTF-8", () => {
    const field: TestPart = {
      headers: ['Content-Disposition: form-data; name="city"'],
      content: "Kraków 🇵🇱",
    };

    expect(parseMultipart(multipart([field]), BOUNDARY).fields).toEqual({ city: "Kraków 🇵🇱" });
  });

  it("donne le type application/octet-stream à un fichier sans Content-Type", () => {
    const file: TestPart = {
      headers: ['Content-Disposition: form-data; name="doc"; filename="notes"'],
      content: "abc",
    };

    expect(parseMultipart(multipart([file]), BOUNDARY).files[0]?.contentType).toBe(
      "application/octet-stream",
    );
  });

  it("lit les en-têtes sans tenir compte de la casse ni de l'ordre", () => {
    const file: TestPart = {
      headers: ["content-type: text/plain", 'content-disposition: form-data; filename="a.txt"; name="doc"'],
      content: "abc",
    };

    expect(parseMultipart(multipart([file]), BOUNDARY).files[0]).toMatchObject({
      field: "doc",
      filename: "a.txt",
      contentType: "text/plain",
    });
  });

  it("accepte un champ vide", () => {
    const empty: TestPart = { headers: ['Content-Disposition: form-data; name="summary"'], content: "" };

    expect(parseMultipart(multipart([empty]), BOUNDARY).fields).toEqual({ summary: "" });
  });

  it("ignore le texte avant la première frontière (préambule)", () => {
    const body = Buffer.concat([Buffer.from(`préambule${CRLF}`), multipart([titleField])]);

    expect(parseMultipart(body, BOUNDARY).fields).toEqual({ title: "Rome" });
  });

  it("renvoie des listes vides pour un corps sans aucune partie", () => {
    expect(parseMultipart(Buffer.from(`--${BOUNDARY}--${CRLF}`), BOUNDARY)).toEqual({
      fields: {},
      files: [],
    });
  });

  it.each([
    ["un corps sans frontière", Buffer.from("Rome")],
    [
      "un corps coupé avant la frontière de fin",
      Buffer.from(`--${BOUNDARY}${CRLF}Content-Disposition: form-data; name="a"${CRLF}${CRLF}Rome`),
    ],
    ["une partie sans ligne vide après les en-têtes", Buffer.from(`--${BOUNDARY}${CRLF}Content-Disposition: form-data; name="a"`)],
    ["une frontière suivie d'autre chose qu'une fin de ligne", Buffer.from(`--${BOUNDARY}xx`)],
    [
      "une partie sans Content-Disposition",
      multipart([{ headers: ["Content-Type: text/plain"], content: "x" }]),
    ],
    [
      "une partie qui n'est pas form-data",
      multipart([{ headers: ['Content-Disposition: attachment; name="a"'], content: "x" }]),
    ],
    [
      "une partie sans nom",
      multipart([{ headers: ['Content-Disposition: form-data; filename="a.png"'], content: "x" }]),
    ],
    [
      "une ligne d'en-tête sans deux-points",
      multipart([{ headers: ['Content-Disposition: form-data; name="a"', "n'importe quoi"], content: "x" }]),
    ],
  ])("refuse %s avec une 400", (_label, body) => {
    expect(() => parseMultipart(body, BOUNDARY)).toThrow(BadRequestError);
  });
});

describe("FIL-01 · readMultipart", () => {
  const headers = { "content-type": `multipart/form-data; boundary=${BOUNDARY}` };

  it("lit la requête morceau par morceau puis l'analyse", async () => {
    const body = multipart([titleField, photoFile]);
    const req = fakeRequest(headers, [body.subarray(0, 10), body.subarray(10, 50), body.subarray(50)]);

    const result = await readMultipart(req, 10_000);

    expect(result.fields).toEqual({ title: "Rome" });
    expect(result.files[0]?.data.equals(PNG_BYTES)).toBe(true);
  });

  it("refuse un autre type que multipart/form-data avec une 415", async () => {
    const req = fakeRequest({ "content-type": "application/json" }, [Buffer.from("{}")]);

    await expect(readMultipart(req, 10_000)).rejects.toBeInstanceOf(UnsupportedMediaTypeError);
  });

  it("refuse un multipart sans frontière avec une 400", async () => {
    const req = fakeRequest({ "content-type": "multipart/form-data" }, [Buffer.from("x")]);

    await expect(readMultipart(req, 10_000)).rejects.toBeInstanceOf(BadRequestError);
  });

  it("refuse une requête sans Content-Type avec une 415", async () => {
    const req = fakeRequest({}, [Buffer.from("x")]);

    await expect(readMultipart(req, 10_000)).rejects.toBeInstanceOf(UnsupportedMediaTypeError);
  });

  it("refuse un corps plus gros que la limite avec une 413", async () => {
    const req = fakeRequest(headers, [multipart([titleField, photoFile])]);

    await expect(readMultipart(req, 20)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("transmet l'erreur d'une connexion coupée", async () => {
    const req = new IncomingMessage(new Socket());
    req.headers = headers;
    const promise = readMultipart(req, 10_000);

    req.destroy(new Error("connexion coupée"));

    await expect(promise).rejects.toThrow("connexion coupée");
  });
});
