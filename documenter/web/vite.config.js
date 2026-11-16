import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Cytoscape (through 3.35.0) counts a node's missing background image as drawn
// in one of the two passes that draw images, so every node flips between
// `:backgrounding` and not on every draw and restyles itself. The restyle drops
// its cached texture, so panning and dragging redraw and restyle every node, on
// every frame. Counting only images the node has keeps it still.
const cytoscapeBackgrounding = {
  name: "cytoscape-backgrounding",
  transform(code, id) {
    if (!/[\\/]cytoscape[\\/]dist[\\/]/.test(id)) return null;
    const bug = /(bgContainment === 'inside'\) \{\s*)totalCompleted\+\+;/;
    if (!bug.test(code)) throw new Error(`cytoscape-backgrounding: the line to fix is gone from ${id}; check whether Cytoscape fixed it`);
    return { code: code.replace(bug, "$1if (urlDefined[_i]) totalCompleted++;"), map: null };
  },
};

export default defineConfig({
  plugins: [react(), cytoscapeBackgrounding],
  resolve: {
    alias: [
      {
        find: /^shiki\/langs$/,
        replacement: fileURLToPath(new URL("./src/shikiLanguages.js", import.meta.url)),
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
});
