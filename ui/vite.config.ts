import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const devPort = Number(process.env.POCKETCONTEXT_MAIL_DEV_PORT) || 8111;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, "index.html"),
      },
      output: {
        // Filenames must match pocketcontext-core appserver.ReaderAssetName:
        // ^[A-Za-z0-9_-]+\.(js|css|woff2|svg)$
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: devPort,
    strictPort: true,
    cors: false,
    fs: {
      strict: true,
      allow: [rootDir, resolve(rootDir, "../../pocketcontext-mirror-kit/packages/ui-kit")],
    },
  },
});
