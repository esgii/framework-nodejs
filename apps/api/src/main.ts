import { ConfigError, createCli, type Kernel } from "@carnet/framework";
import { createApp } from "./app.js";
import { config } from "./config.js";

/**
 * Crée le kernel de l'app, ou arrête le programme avec un message clair si la config est invalide.
 * Utilisée par : main.ts, au démarrage.
 */
function boot(): Kernel {
  try {
    return createApp(config).kernel;
  } catch (error: unknown) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

export const kernel = boot();

await kernel.start();
console.log(`[api] à l'écoute sur http://${config.server.host}:${config.server.port}`);

// BON-04 : `npm run cli` pilote le serveur depuis le terminal (start, stop, pause, port…).
// Seulement avec --cli : en production (Docker), personne ne tape au clavier.
if (process.argv.includes("--cli")) {
  createCli(kernel, { input: process.stdin, output: process.stdout });
}