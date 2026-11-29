import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // apps/test : tests du schéma SQL de l'app, hors couverture du framework
    include: ["packages/framework/test/**/*.test.ts", "apps/test/**/*.test.ts"],
    setupFiles: ["./packages/framework/test/setup.ts"],
    environment: "node",
    // ordre aléatoire pour repérer les tests qui dépendent les uns des autres.
    sequence: { shuffle: true },
    coverage: {
      provider: "v8",
      include: ["packages/framework/src/**/*.ts", "apps/api/test/**/*.test.ts"],
      exclude: ["apps/**", "**/*.d.ts"],
      reporter: ["text", "html"],
      reportsDirectory: "coverage",
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
