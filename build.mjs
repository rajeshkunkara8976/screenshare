// Bundles the two browser entry points and enforces the "view-only" guarantees at build time.
import { build } from "esbuild";
import { readFileSync } from "node:fs";

await build({
  entryPoints: { share: "src/client/share.ts", watch: "src/client/watch.ts" },
  outdir: "public/assets",
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
});

// Guardrails: the viewer bundle must never contain any capture/camera/mic API, and the sharer
// bundle must never ask for camera/mic. If someone adds one by accident, the build fails.
const forbidden = {
  "public/assets/watch.js": ["getDisplayMedia", "getUserMedia", "addTrack(", "createDataChannel"],
  "public/assets/share.js": ["getUserMedia", "createDataChannel", "ondatachannel"],
};
let failed = false;
for (const [file, words] of Object.entries(forbidden)) {
  const src = readFileSync(file, "utf8");
  for (const w of words) {
    if (src.includes(w)) {
      console.error(`BUILD GUARD FAILED: ${file} contains "${w}"`);
      failed = true;
    }
  }
}
if (failed) process.exit(1);
console.log("built public/assets/{share,watch}.js (view-only guards passed)");
