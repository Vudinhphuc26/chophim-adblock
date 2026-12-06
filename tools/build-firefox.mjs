import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist", "firefox");

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));

// Firefox MV3 uses event pages (background.scripts) instead of service_worker.
const firefoxManifest = {
  ...manifest,
  background: {
    scripts: [manifest.background.service_worker],
    type: "module",
  },
  browser_specific_settings: {
    gecko: {
      id: "chophim-adblock@vudinhphuc26.github.io",
      strict_min_version: "128.0",
      data_collection_permissions: { required: ["none"] },
    },
    gecko_android: {
      strict_min_version: "128.0",
    },
  },
};

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const entry of ["background", "content", "icons", "popup", "shared", "LICENSE", "README.md"]) {
  fs.cpSync(path.join(ROOT, entry), path.join(OUT_DIR, entry), { recursive: true });
}
fs.writeFileSync(
  path.join(OUT_DIR, "manifest.json"),
  `${JSON.stringify(firefoxManifest, null, 2)}\n`
);

const zipName = `chophim-adblock-firefox-v${manifest.version}.zip`;
const zipPath = path.join(ROOT, "dist", zipName);
fs.rmSync(zipPath, { force: true });
execFileSync("zip", ["-r", "-X", zipPath, ".", "-x", "*.DS_Store"], { cwd: OUT_DIR, stdio: "ignore" });
console.log(`Built ${path.relative(ROOT, zipPath)}`);
