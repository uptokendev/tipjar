import { defineConfig } from "vite";

// One self-contained file: dist/embed.js. The web app serves it at /embed.js.
export default defineConfig({
  build: {
    target: "es2018",
    lib: { entry: "src/embed.ts", formats: ["iife"], name: "TipJarEmbed", fileName: () => "embed.js" },
    emptyOutDir: true,
  },
});
