import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The SDK imports AppState from react-native; tests run in jsdom with a controllable stand-in.
    alias: { "react-native": new URL("./tests/stubs/react-native.ts", import.meta.url).pathname },
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
  },
});
