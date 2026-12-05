/** authenticate(secret, { queryParam }) : le jeton lu dans ?token=… (BON-02, routes WebSocket). */
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { buildContext } from "../../src/http/context.ts";
import { authenticate } from "../../src/middleware/auth.ts";
import { signToken } from "../../src/security/token.ts";
import type { Context, HttpResponse } from "../../src/types.ts";

const SECRET = "un-secret-de-test-d-au-moins-32-caracteres";
const OK: HttpResponse = { status: 200, headers: {}, body: "ok" };
const TOKEN = signToken({ sub: 42, role: "user" }, SECRET, 3600);

/** Un contexte pour cette adresse, avec ou sans en-tête Authorization. */
function contextFor(url: string, authorization?: string): Context {
  const req = new IncomingMessage(new Socket());
  req.url = url;
  if (authorization !== undefined) req.headers.authorization = authorization;
  return buildContext(req);
}

describe("authenticate avec queryParam", () => {
  it("lit le jeton dans la query quand l'en-tête est absent", async () => {
    const ctx = contextFor(`/live?token=${TOKEN}`);
    const response = await authenticate(SECRET, { queryParam: "token" })(
      ctx,
      async () => OK,
    );
    expect(response).toBe(OK);
    expect(ctx.user).toEqual({ id: "42", role: "user" });
  });

  it("401 si ni l'en-tête ni le paramètre ne sont là", async () => {
    const ctx = contextFor("/live");
    await expect(
      authenticate(SECRET, { queryParam: "token" })(ctx, async () => OK),
    ).rejects.toMatchObject({
      status: 401,
    });
  });

  it("401 pour un jeton invalide dans la query", async () => {
    const ctx = contextFor("/live?token=faux");
    await expect(
      authenticate(SECRET, { queryParam: "token" })(ctx, async () => OK),
    ).rejects.toMatchObject({
      status: 401,
      message: "Invalid token",
    });
  });

  it("l'en-tête reste prioritaire sur la query", async () => {
    const other = signToken({ sub: 9, role: "admin" }, SECRET, 3600);
    const ctx = contextFor(`/live?token=${TOKEN}`, `Bearer ${other}`);
    await authenticate(SECRET, { queryParam: "token" })(ctx, async () => OK);
    expect(ctx.user).toEqual({ id: "9", role: "admin" });
  });

  it("sans l'option, un jeton dans la query est ignoré", async () => {
    const ctx = contextFor(`/live?token=${TOKEN}`);
    await expect(
      authenticate(SECRET)(ctx, async () => OK),
    ).rejects.toMatchObject({ status: 401 });
  });
});
