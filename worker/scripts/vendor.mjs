// Copies third-party browser assets from node_modules into public/static so
// the site serves them from its own origin (no Google Fonts / unpkg /
// jsDelivr — those are slow or unreachable in mainland China, and a CDN
// outage should not break the map or the graph).
//
//   npm run vendor
//
// The copies are committed; re-run after bumping one of the packages.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const copies = [
  ["d3/dist/d3.min.js", "vendor/d3.min.js"],
  ["leaflet/dist/leaflet.js", "vendor/leaflet/leaflet.js"],
  ["leaflet/dist/leaflet.css", "vendor/leaflet/leaflet.css"],
  ["leaflet/dist/images", "vendor/leaflet/images"],
  ["opencc-js/dist/umd/cn2t.js", "vendor/opencc-cn2t.js"],
  ["@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "fonts/inter-latin.woff2"],
  ["@fontsource-variable/fraunces/files/fraunces-latin-opsz-normal.woff2", "fonts/fraunces-latin.woff2"],
  ["@fontsource-variable/fraunces/files/fraunces-latin-opsz-italic.woff2", "fonts/fraunces-latin-italic.woff2"],
];
for (const [from, to] of copies) {
  const dst = resolve(root, "public/static", to);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(resolve(root, "node_modules", from), dst, { recursive: true });
  console.log("vendored", to);
}
