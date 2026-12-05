/**
 * Banc de test de l'app : une vraie base PostgreSQL et un vrai kernel, avec les routes de l'app.
 *
 * Isolation (QA-01, § 2.10) :
 * - la base : chaque fichier de test a son propre schéma PostgreSQL (son « dossier » de tables),
 *   créé avec la migration de l'app puis supprimé ; les tables sont vidées avant chaque test ;
 * - les fichiers envoyés : un dossier temporaire par test, supprimé après ;
 * - les routes : le registre est vidé entre deux tests (test/setup.ts), elles sont donc
 *   redéclarées par startApp(), qui assemble l'app avec createApp() comme main.ts.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FrameworkConfig, Role } from "@carnet/framework";
import pg from "pg";
import { createApp } from "../../api/src/app.js";
import { signToken } from "../../../packages/framework/src/security/token.ts";

const TEST_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://postgres:test@localhost:5432/test";
const MIGRATIONS = new URL("../../api/migrations/", import.meta.url);
const JWT_SECRET = "x".repeat(32);

/** Une base de test : un schéma à part, et un client pour préparer ou vérifier les données. */
export interface TestDatabase {
  /** L'adresse que le kernel utilise : elle pointe sur le schéma de ce fichier. */
  readonly url: string;
  /** Requêtes de préparation et de vérification, dans le même schéma. */
  readonly sql: pg.Client;
  /** Vide toutes les tables (avant chaque test). */
  reset(): Promise<void>;
  /** Supprime le schéma et ferme le client (après le fichier). */
  drop(): Promise<void>;
}

/** Crée un schéma neuf et y applique la migration de l'app. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const schema = `app_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  // options=-c search_path=… : chaque connexion du kernel travaille dans ce schéma.
  const url = `${TEST_URL}?options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  const admin = new pg.Client({ connectionString: TEST_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.end();

  const sql = new pg.Client({ connectionString: url });
  await sql.connect();
  // Toutes les migrations, dans l'ordre des noms (001_, 002_…), comme Postgres au premier démarrage.
  const files = (await readdir(MIGRATIONS))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    await sql.query(await readFile(new URL(file, MIGRATIONS), "utf8"));
  }

  return {
    url,
    sql,
    async reset() {
      await sql.query(
        "TRUNCATE users, journeys, steps, comments, tags, journey_tags RESTART IDENTITY CASCADE",
      );
    },
    async drop() {
      await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    },
  };
}

/** Réserve un port libre auprès du système, puis le relâche pour le donner au kernel. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (address === null || typeof address === "string")
    throw new Error("no port");
  return address.port;
}

/** Une app démarrée pour un test. */
export interface TestApp {
  /** http://127.0.0.1:<port> */
  readonly base: string;
  /** Le dossier temporaire où les fichiers envoyés sont rangés. */
  readonly uploadsDir: string;
  /** Arrête le serveur et supprime le dossier temporaire. */
  stop(): Promise<void>;
}

/**
 * Assemble l'app comme main.ts (createApp) et la démarre sur la base de test.
 * `overrides` remplace des parties de la config, par exemple une limite de débit basse.
 */
export async function startApp(
  database: TestDatabase,
  overrides: Partial<FrameworkConfig> = {},
): Promise<TestApp> {
  const uploadsDir = await mkdtemp(path.join(tmpdir(), "carnet-app-"));
  const config: FrameworkConfig = {
    env: "production",
    server: {
      host: "127.0.0.1",
      port: await freePort(),
      bodyLimitBytes: 100_000,
    },
    database: { url: database.url },
    auth: { jwtSecret: JWT_SECRET, jwtTtlSeconds: 3600, bcryptCost: 4 },
    cors: { enabled: false, origins: [] },
    uploads: {
      dir: uploadsDir,
      maxBytes: 1000,
      allowedTypes: ["image/png", "image/jpeg"],
    },
    securityHeaders: {},
    rateLimit: { max: 1000, windowMs: 60_000 },
    api: { defaultVersion: "v1" },
    ...overrides,
  };
  const { kernel, stop } = createApp(config);
  await kernel.start();
  return {
    base: `http://127.0.0.1:${config.server.port}`,
    uploadsDir,
    async stop() {
      await stop();
      await rm(uploadsDir, { recursive: true, force: true });
    },
  };
}

/** Crée un compte directement en base et renvoie son id et un jeton valide. Rôle « user » par défaut. */
export async function createUser(
  database: TestDatabase,
  email = "lena@example.com",
  role: Role = "user",
): Promise<{ id: number; token: string }> {
  const { rows } = await database.sql.query<{ id: number }>(
    "INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, 'not-a-real-hash', 'Test', $2) RETURNING id",
    [email, role],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("user not created");
  return { id, token: signToken({ sub: id, role }, JWT_SECRET, 3600) };
}
