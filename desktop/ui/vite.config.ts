import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { previewProjectServer } from "./previewProjectServer";
import { checkReleaseAssets } from "./releaseAssets";

export default defineConfig({
  plugins: [
    previewProjectServer(),
    {
      name: "whiteboard-release-assets",
      apply: "build",
      configResolved(config) { checkReleaseAssets(config.publicDir); },
    },
  ],
  esbuild: { jsx: "automatic" },
  envDir: false,
  server: {
    host: "127.0.0.1",
    port: 5183,
    strictPort: true,
    cors: false,
    headers: { "Content-Security-Policy": "frame-ancestors 'none'; connect-src 'self' ws://127.0.0.1:5183 wss://stt-rt.soniox.com ipc: http://ipc.localhost" },
    fs: { allow: [fileURLToPath(new URL(".", import.meta.url)), fileURLToPath(new URL("../assets", import.meta.url))] },
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: { environment: "jsdom", include: ["src/**/*.test.tsx"] },
});
