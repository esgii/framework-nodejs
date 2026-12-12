import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { Kernel, KernelStatus } from "../core/kernel.js";

/**
 * BON-04 (§ 4.4) : piloter le serveur depuis un terminal avec node:readline.
 *
 *   start            démarre le serveur (sans effet s'il tourne déjà)
 *   stop             arrête d'écouter ; la base reste ouverte, start relance
 *   pause / resume   en pause, chaque requête reçoit 503
 *   port <n>         change le port (le serveur est relancé s'il tournait)
 *   host <adresse>   change l'adresse d'écoute (idem)
 *   status           affiche l'état
 *   help             affiche cette liste
 *   exit             arrêt complet : serveur et base fermés, puis la CLI se ferme
 *
 * Chaque commande affiche « en cours… » puis son résultat : on voit en direct ce qui se passe.
 */

/** D'où viennent les commandes et où vont les résultats : le terminal, ou des flux en mémoire dans les tests. */
export interface CliOptions {
    readonly input: Readable;
    readonly output: Writable;
}

export interface Cli {
    /** L'interface readline, exposée pour les tests (ex. simuler un Ctrl+C). */
    readonly readline: Interface;
    /** Résolue quand la CLI est fermée (exit, Ctrl+C, Ctrl+D) et que le kernel est arrêté. */
    readonly closed: Promise<void>;
}

/** Une ligne tapée : le nom de la commande, en minuscules, et ses arguments. */
export interface Command {
    readonly name: string;
    readonly args: readonly string[];
}

const HELP =
    "commandes : start, stop, pause, resume, port <n>, host <adresse>, status, help, exit";

/** "  Port   4000 " → { name: "port", args: ["4000"] } ; une ligne vide donne le nom "". */
export function parseCommand(line: string): Command {
    const words = line.trim().split(/\s+/);
    // slice + join plutôt que words[0] : toujours une chaîne, jamais undefined.
    return { name: words.slice(0, 1).join("").toLowerCase(), args: words.slice(1) };
}

/** Un port valide (0 à 65535, chiffres seulement), ou null. */
export function parsePort(value: string | undefined): number | null {
    if (value === undefined || !/^\d{1,5}$/.test(value)) return null;
    const port = Number(value);
    return port <= 65535 ? port : null;
}

/** L'état en une phrase, ex. « à l'écoute sur http://127.0.0.1:3000 (en pause) ». */
export function describeStatus(status: KernelStatus): string {
    const state = status.listening ? "à l'écoute" : "arrêté";
    const pause = status.paused ? " (en pause)" : "";
    return `${state} sur http://${status.host}:${status.port}${pause}`;
}

/** Démarre la CLI : chaque ligne lue est une commande exécutée sur le kernel. */
export function createCli(kernel: Kernel, options: CliOptions): Cli {
    const readline = createInterface({ input: options.input, output: options.output });
    readline.setPrompt("carnet> ");
    let open = true;

    function write(text: string): void {
        options.output.write(`${text}\n`);
    }

    /** Exécute une commande et renvoie le texte du résultat. */
    async function execute(command: Command): Promise<string> {
        switch (command.name) {
            case "start":
                await kernel.start();
                return describeStatus(kernel.status());
            case "stop":
                await kernel.halt();
                return "serveur arrêté, la base reste ouverte (start pour relancer)";
            case "pause":
                kernel.pause();
                return "en pause : les requêtes reçoivent 503";
            case "resume":
                kernel.resume();
                return "reprise : les requêtes sont de nouveau traitées";
            case "port": {
                const port = parsePort(command.args[0]);
                if (port === null) return "usage : port <0-65535>";
                await kernel.moveTo(port, kernel.status().host);
                return describeStatus(kernel.status());
            }
            case "host": {
                const host = command.args[0];
                if (host === undefined) return "usage : host <adresse>";
                await kernel.moveTo(kernel.status().port, host);
                return describeStatus(kernel.status());
            }
            case "status":
                return describeStatus(kernel.status());
            case "help":
                return HELP;
            case "exit":
                // La fermeture de readline déclenche l'arrêt complet (voir « close » plus bas).
                readline.close();
                return "fermeture : arrêt du serveur et de la base…";
            default:
                return "commande inconnue (help pour la liste)";
        }
    }

    /** Une ligne : affiche « en cours… », exécute, affiche le résultat ou l'erreur, puis l'invite. */
    async function handle(line: string): Promise<void> {
        const command = parseCommand(line);
        if (command.name !== "") {
            write(`[cli] ${command.name} : en cours…`);
            try {
                write(`[cli] ${command.name} : ${await execute(command)}`);
            } catch (error: unknown) {
                // Ex. port déjà pris : la CLI reste ouverte, on peut corriger et recommencer.
                const message = error instanceof Error ? error.message : String(error);
                write(`[cli] ${command.name} : échec, ${message}`);
            }
        }
        if (open) readline.prompt();
    }

    // Une commande à la fois : « port 4000 » tapé pendant un « stop » attend qu'il soit fini.
    let queue: Promise<void> = Promise.resolve();
    readline.on("line", (line: string) => {
        queue = queue.then(() => handle(line));
    });

    // Ctrl+C dans le terminal : readline l'intercepte ; on ferme proprement comme exit.
    readline.on("SIGINT", () => readline.close());

    const closed = new Promise<void>((resolve, reject) => {
        readline.on("close", () => {
            open = false;
            // On laisse finir la commande en cours, puis arrêt complet : serveur et base.
            queue
                .then(() => kernel.stop())
                .then(() => {
                    write("[cli] serveur et base fermés");
                    resolve();
                }, reject);
        });
    });

    write(`[cli] ${HELP}`);
    readline.prompt();
    return { readline, closed };
}