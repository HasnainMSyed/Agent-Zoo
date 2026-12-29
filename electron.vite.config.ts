import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";

const shared = { "@shared": resolve(import.meta.dirname, "src/shared") };

/** Bundles only the CPU/WASM ONNX Runtime files (15 MB) and drops the unused 29 MB WebGPU/asyncify WASM asset. */
function copyOnnxWasmRuntime(): Plugin {
  const files = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];
  return {
    name: "copy-onnx-wasm-runtime",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const key of Object.keys(bundle)) {
        if (/ort-wasm-simd-threaded\.asyncify.*\.wasm$/.test(key)) {
          delete bundle[key];
        }
      }
    },
    closeBundle() {
      const srcDir = resolve(import.meta.dirname, "node_modules/onnxruntime-web/dist");
      const outDir = resolve(import.meta.dirname, "out/renderer/ort");
      mkdirSync(outDir, { recursive: true });
      for (const name of files) {
        copyFileSync(resolve(srcDir, name), resolve(outDir, name));
      }
    },
  };
}

export default defineConfig({
  main: { resolve: { alias: shared } },
  preload: {
    resolve: { alias: shared },
    // Sandboxed preloads must be CommonJS.
    build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } },
  },
  renderer: {
    resolve: { alias: { ...shared, "@renderer": resolve(import.meta.dirname, "src/renderer/src") } },
    worker: { format: "es" },
    plugins: [react(), copyOnnxWasmRuntime()],
  },
});
