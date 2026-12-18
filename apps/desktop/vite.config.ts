import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri 2 约定：固定端口 1420，与 src-tauri/tauri.conf.json 的 devUrl 保持一致
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "es2021",
    outDir: "dist",
    emptyOutDir: true,
  },
});
