import { ConfigError, createCli, type Kernel } from "@carnet/framework";
import { createApp } from "./app.js";
import { config } from "./config.js";

/** Crée le kernel ; une config incorrecte arrête le programme avec un message clair. */
function boot(): Kernel {
  try {
    // Routes, kernel, limitation de débit, compression et métriques : voir app.ts.
    return createApp(config).kernel;
  } catch (error: unknown) {
    if (error instanceof ConfigError) {
      // Le message nomme chaque valeur fautive (CFG-03).
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

/** Le kernel de l'app, exporté une seule fois, depuis ce fichier de démarrage (§ 2.1). */
export const kernel = boot();

// Sur SIGTERM (docker stop) ou Ctrl+C, le kernel s'arrête proprement tout seul (KRN-03, DEP-05).

await kernel.start();
console.log(`[api] à l'écoute sur http://${config.server.host}:${config.server.port}`);

// BON-04 : `npm run cli` pilote le serveur depuis le terminal (start, stop, pause, port…).
// Seulement avec --cli : en production (Docker), personne ne tape au clavier.
if (process.argv.includes("--cli")) {
  createCli(kernel, { input: process.stdin, output: process.stdout });
}