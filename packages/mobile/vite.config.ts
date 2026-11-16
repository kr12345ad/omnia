import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

export default defineConfig({
  base: "/",
  plugins: [solid()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    target: "esnext",
    minify: "esbuild",
    cssMinify: "esbuild",
    reportCompressedSize: false,
  },
  server: {
    host: "0.0.0.0",
    port: 3001,
  },
})
