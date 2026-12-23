#!/usr/bin/env node
/* Keep the SNL desktop app on the SNL release version.
 *
 *   node bin/sync-versions.js   copy package.json's version into every LINKED_PACKAGES manifest and lockfile
 *
 * Runs as the root `version` lifecycle script, so `npm version patch --no-git-tag-version` bumps every package
 * together; `node bin/changelog.js check` fails when they differ. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Packages that ship under the SNL release version (the SNL desktop app). */
export const LINKED_PACKAGES = ["experiments/snl-desktop"];

const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** The version in each linked package.json and lockfile, as [{path, version}]. */
export function linkedVersions(root = ".") {
  return LINKED_PACKAGES.flatMap(dir => {
    const manifest = join(dir, "package.json"), lock = join(dir, "package-lock.json"), lockJson = readJson(join(root, lock));
    return [
      { path: manifest, version: readJson(join(root, manifest)).version },
      { path: lock, version: lockJson.version },
      { path: `${lock} packages[""]`, version: lockJson.packages?.[""]?.version },
    ];
  });
}

/** Set every linked package.json and lockfile to `version`. */
export function syncVersions(version, root = ".") {
  for (const dir of LINKED_PACKAGES) {
    const manifest = join(root, dir, "package.json"), lock = join(root, dir, "package-lock.json");
    writeJson(manifest, { ...readJson(manifest), version });
    const lockJson = readJson(lock);
    lockJson.version = version;
    if (lockJson.packages?.[""]) lockJson.packages[""].version = version;
    writeJson(lock, lockJson);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const version = readJson("package.json").version;
  syncVersions(version);
  console.log(`Linked packages set to ${version}: ${LINKED_PACKAGES.join(", ")}`);
}
