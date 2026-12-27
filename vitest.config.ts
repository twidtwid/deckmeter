import { defineConfig } from "vitest/config";
import { transformWithOxc } from "vite";

// Tests that run the generators or the built plugin. `npm run test:fast` skips them for the inner loop; `check`
// and CI run both projects.
const integrationTests = [
  "test/build-pipeline.test.ts",
  "test/health-diagnostics.test.ts",
  "test/keypad-profiles.test.ts",
  "test/no-native.test.ts",
  "test/plugin.test.ts",
];

export default defineConfig({
  plugins: [
    {
      name: "test-legacy-action-decorators",
      enforce: "pre",
      async transform(code, id) {
        if (!id.includes("/src/actions/") || !id.endsWith(".ts")) return;
        return transformWithOxc(code, id, {
          lang: "ts",
          target: "es2023",
          decorator: { legacy: true },
        });
      },
    },
  ],
  test: {
    coverage: { enabled: false },
    environment: "node",
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/**/*.test.ts"],
          exclude: integrationTests,
        },
      },
      {
        extends: true,
        test: { name: "integration", include: integrationTests },
      },
    ],
  },
});
