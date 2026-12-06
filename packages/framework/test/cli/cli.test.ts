/** BON-04 : la CLI, testée avec un faux kernel et des flux en mémoire à la place du terminal. */
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
    createCli,
    describeStatus,
    parseCommand,
    parsePort,
    type Cli,
} from "../../src/cli/cli.js";
import type { Kernel, KernelStatus } from "../../src/core/kernel.js";

/** Un faux kernel : il note chaque appel et garde un état simple. */
function fakeKernel(overrides: Partial<Kernel> = {}): { kernel: Kernel; calls: string[] } {
    const calls: string[] = [];
    let state: KernelStatus = { listening: false, paused: false, port: 3000, host: "127.0.0.1" };
    const kernel: Kernel = {
        use: () => {},
        start: async () => {
            calls.push("start");
            state = { ...state, listening: true };
        },
        halt: async () => {
            calls.push("halt");
            state = { ...state, listening: false };
        },
        pause: () => {
            calls.push("pause");
            state = { ...state, paused: true };
        },
        resume: () => {
            calls.push("resume");
            state = { ...state, paused: false };
        },
        moveTo: async (port, host) => {
            calls.push(`moveTo ${port} ${host}`);
            state = { ...state, port, host };
        },
        status: () => state,
        stop: async () => {
            calls.push("stop");
        },
        ...overrides,
    };
    return { kernel, calls };
}

/** Lance la CLI ; `type(ligne)` tape une commande et attend que son résultat soit affiché. */
function open(kernel: Kernel): {
    cli: Cli;
    output: () => string;
    type: (line: string, expected: string) => Promise<void>;
} {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = "";
    output.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const cli = createCli(kernel, { input, output });
    return {
        cli,
        output: () => text,
        async type(line, expected) {
            input.write(`${line}\n`);
            await vi.waitFor(() => expect(text).toContain(expected));
        },
    };
}

describe("parseCommand", () => {
    it("sépare le nom (en minuscules) et les arguments, espaces en trop ignorés", () => {
        expect(parseCommand("  Port   4000 ")).toEqual({ name: "port", args: ["4000"] });
    });

    it("une ligne vide donne un nom vide", () => {
        expect(parseCommand("   ")).toEqual({ name: "", args: [] });
    });
});

describe("parsePort", () => {
    it.each([
        ["4000", 4000],
        ["0", 0],
        ["65535", 65535],
        ["65536", null],
        ["abc", null],
        ["-1", null],
        [undefined, null],
    ])("%s → %s", (value, expected) => {
        expect(parsePort(value)).toBe(expected);
    });
});

describe("describeStatus", () => {
    it("serveur arrêté", () => {
        expect(describeStatus({ listening: false, paused: false, port: 3000, host: "127.0.0.1" })).toBe(
            "arrêté sur http://127.0.0.1:3000",
        );
    });

    it("serveur à l'écoute et en pause", () => {
        expect(describeStatus({ listening: true, paused: true, port: 80, host: "0.0.0.0" })).toBe(
            "à l'écoute sur http://0.0.0.0:80 (en pause)",
        );
    });
});

describe("createCli : les commandes", () => {
    it("affiche la liste des commandes et l'invite au lancement", () => {
        const { output } = open(fakeKernel().kernel);

        expect(output()).toContain("[cli] commandes : start, stop");
        expect(output()).toContain("carnet> ");
    });

    it("start, pause, resume, stop : appelle le kernel et affiche « en cours » puis le résultat", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        await cli.type("start", "[cli] start : à l'écoute sur http://127.0.0.1:3000");
        await cli.type("pause", "[cli] pause : en pause");
        await cli.type("resume", "[cli] resume : reprise");
        await cli.type("stop", "[cli] stop : serveur arrêté");

        expect(cli.output()).toContain("[cli] start : en cours…");
        expect(calls).toEqual(["start", "pause", "resume", "halt"]);
    });

    it("port et host : changent l'adresse en gardant l'autre moitié", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        await cli.type("port 4000", "[cli] port : arrêté sur http://127.0.0.1:4000");
        await cli.type("host 0.0.0.0", "[cli] host : arrêté sur http://0.0.0.0:4000");

        expect(calls).toEqual(["moveTo 4000 127.0.0.1", "moveTo 4000 0.0.0.0"]);
    });

    it("port ou host invalide : affiche l'usage sans appeler le kernel", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        await cli.type("port abc", "[cli] port : usage : port <0-65535>");
        await cli.type("host", "[cli] host : usage : host <adresse>");

        expect(calls).toEqual([]);
    });

    it("status, help et commande inconnue", async () => {
        const cli = open(fakeKernel().kernel);

        await cli.type("status", "[cli] status : arrêté sur http://127.0.0.1:3000");
        await cli.type("help", "[cli] help : commandes :");
        await cli.type("danse", "[cli] danse : commande inconnue (help pour la liste)");
    });

    it("ligne vide : rien n'est exécuté, l'invite revient", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        await cli.type("", "carnet> carnet> ");

        expect(calls).toEqual([]);
    });
});

describe("createCli : les erreurs", () => {
    it("une commande qui échoue affiche l'erreur, et la CLI reste utilisable", async () => {
        const { kernel } = fakeKernel({
            start: async () => {
                throw new Error("listen EADDRINUSE");
            },
        });
        const cli = open(kernel);

        await cli.type("start", "[cli] start : échec, listen EADDRINUSE");
        await cli.type("status", "[cli] status : arrêté");
    });

    it("une erreur qui n'est pas une Error est affichée telle quelle", async () => {
        const { kernel } = fakeKernel({
            halt: async () => {
                throw "occupé";
            },
        });
        const cli = open(kernel);

        await cli.type("stop", "[cli] stop : échec, occupé");
    });
});

describe("createCli : la fermeture", () => {
    it("exit : arrêt complet du kernel (serveur et base), puis closed est résolue", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        await cli.type("exit", "[cli] exit : fermeture");
        await cli.cli.closed;

        expect(calls).toEqual(["stop"]);
        expect(cli.output()).toContain("[cli] serveur et base fermés");
    });

    it("Ctrl+C : même fermeture propre que exit", async () => {
        const { kernel, calls } = fakeKernel();
        const cli = open(kernel);

        cli.cli.readline.emit("SIGINT");
        await cli.cli.closed;

        expect(calls).toEqual(["stop"]);
    });

    it("si l'arrêt du kernel échoue, closed est rejetée avec l'erreur", async () => {
        const { kernel } = fakeKernel({
            stop: async () => {
                throw new Error("base injoignable");
            },
        });
        const cli = open(kernel);

        cli.cli.readline.close();

        await expect(cli.cli.closed).rejects.toThrow("base injoignable");
    });
});