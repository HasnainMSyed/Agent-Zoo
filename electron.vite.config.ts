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

const PROD_CSP =
  "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

/** Injects the strict Content-Security-Policy meta tag into the built renderer HTML. */
function injectProdCsp(): Plugin {
  return {
    name: "inject-prod-csp",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace(
        "<head>",
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`,
      );
    },
  };
}

/** Drops legacy KaTeX .woff/.ttf fallbacks (Electron/Chromium always uses .woff2), saving ~880 KB. */
function trimLegacyKatexFonts(): Plugin {
  return {
    name: "trim-legacy-katex-fonts",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css$/.test(id)) return null;
      return code
        .replace(/,\s*url\([^)]+\.woff\)\s*format\(["']woff["']\)/g, "")
        .replace(/,\s*url\([^)]+\.ttf\)\s*format\(["']truetype["']\)/g, "");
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
    plugins: [react(), copyOnnxWasmRuntime(), injectProdCsp(), trimLegacyKatexFonts()],
  },
});
