/**
 * SEC-05 : la sécurité de bout en bout. Chaque cas passe par une vraie route protégée
 * (authenticate + requireRole + gestionnaire d'erreurs), et on regarde la réponse
 * HTTP que le client reçoit vraiment. Un test par cas.
 *
 * Les cas détaillés sont testés à leur niveau, et ne sont pas refaits ici :
 * - hachage et sel : password.test.ts ;
 * - jeton modifié, alg: none, autre algorithme : token.test.ts (verifyToken) ;
 * - en-têtes Authorization mal formés : auth.test.ts.
 */
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withErrorHandling } from "../../src/core/pipeline.ts";
import { buildContext } from "../../src/http/context.ts";
import { toErrorResponse } from "../../src/http/error-handler.ts";
import { authenticate } from "../../src/middleware/auth.ts";
import { compose } from "../../src/middleware/compose.ts";
import { requireRole } from "../../src/middleware/role.ts";
import { signToken } from "../../src/security/token.ts";
import type { HttpResponse } from "../../src/types.ts";

const SECRET = "un-secret-de-test-d-au-moins-32-caracteres";
const ONE_HOUR = 3600;

/** Ce que le serveur écrit dans ses logs pendant le test. */
let logs: Record<string, unknown>[] = [];

/** Une route réservée aux admins, montée comme dans l'appli, en production. */
const adminRoute = withErrorHandling(
  compose([authenticate(SECRET), requireRole("admin")], (ctx) => ({
    status: 200,
    headers: {},
    body: { hello: ctx.user?.id },
  })),
  (error) => toErrorResponse(error, "production", (entry) => logs.push(entry)),
);

/** Envoie une requête à la route, avec ou sans jeton. */
function call(token?: string): Promise<HttpResponse> {
  const req = new IncomingMessage(new Socket());
  if (token !== undefined) req.headers.authorization = `Bearer ${token}`;
  return adminRoute(buildContext(req));
}

/** La réponse d'erreur au format unique du framework. */
function errorBody(code: string, message: string): unknown {
  return { error: { code, message, details: [] } };
}

afterEach(() => {
  logs = [];
  vi.useRealTimers();
});

describe("SEC-05 : jetons et rôles, vus par le client", () => {
  it("jeton valide et rôle admin → 200", async () => {
    const response = await call(
      signToken({ sub: 42, role: "admin" }, SECRET, ONE_HOUR),
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ hello: "42" });
  });

  it("jeton absent → 401", async () => {
    const response = await call();

    expect(response.status).toBe(401);
    expect(response.body).toEqual(
      errorBody("UNAUTHORIZED", "Authentication required"),
    );
  });

  it("jeton expiré : valable 1 h, encore accepté à 59 min 59 s, refusé à 1 h → 401", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const token = signToken({ sub: 42, role: "admin" }, SECRET, ONE_HOUR);

    vi.setSystemTime(start + (ONE_HOUR - 1) * 1000);
    expect((await call(token)).status).toBe(200);

    vi.setSystemTime(start + ONE_HOUR * 1000);
    const response = await call(token);

    expect(response.status).toBe(401);
    expect(response.body).toEqual(errorBody("UNAUTHORIZED", "Token expired"));
  });

  it("mauvaise signature (un autre secret) → 401", async () => {
    const response = await call(
      signToken(
        { sub: 42, role: "admin" },
        "un-autre-secret-de-test-d-au-moins-32-car",
        ONE_HOUR,
      ),
    );

    expect(response.status).toBe(401);
    expect(response.body).toEqual(errorBody("UNAUTHORIZED", "Invalid token"));
  });

  it("rôle insuffisant : jeton valide, mais rôle user → 403", async () => {
    const response = await call(
      signToken({ sub: 42, role: "user" }, SECRET, ONE_HOUR),
    );

    expect(response.status).toBe(403);
    expect(response.body).toEqual(errorBody("FORBIDDEN", "Insufficient role"));
  });
});

describe("SEC-05 : rien de secret ne fuit", () => {
  it("le jeton n'apparaît ni dans la réponse ni dans les logs", async () => {
    const token = signToken(
      { sub: 42, role: "admin" },
      "un-autre-secret-de-test-d-au-moins-32-car",
      ONE_HOUR,
    );

    const response = await call(token);

    expect(JSON.stringify(response).includes(token)).toBe(false);
    expect(logs.length).toBe(1);
    expect(JSON.stringify(logs).includes(token)).toBe(false);
    expect(JSON.stringify(logs).includes(SECRET)).toBe(false);
  });
});
