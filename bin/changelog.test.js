import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLinkedVersions, checkRelease, releaseNotes } from "./changelog.js";
import { LINKED_PACKAGES, linkedVersions, syncVersions } from "./sync-versions.js";

const ready = `# Changelog

## [Unreleased]

## [1.1.0] - 2026-10-20

### Added
- Something.

## [1.0.0] - 2026-10-05

### Added
- Initial.
`;

test("a PR that bumped the version, dated the release and emptied [Unreleased] is release-ready", () => {
  assert.deepEqual(checkRelease(ready, "1.1.0", "1.0.0"), []);
  assert.equal(releaseNotes(ready, "1.1.0"), "### Added\n- Something.");
  assert.equal(releaseNotes(ready, "2.0.0"), null);
});

test("an unchanged or lower version is rejected", () => {
  assert.match(checkRelease(ready.replace("1.1.0", "1.0.0").replace("## [1.0.0] - 2026-10-05", "## [0.9.0] - 2026-10-05"), "1.0.0", "1.0.0").join(), /must be above 1\.0\.0/);
  assert.match(checkRelease(ready, "1.1.0", "1.2.0").join(), /must be above 1\.2\.0/);
});

test("lines left under [Unreleased] are rejected", () => {
  const text = ready.replace("## [Unreleased]\n", "## [Unreleased]\n\n### Fixed\n- Forgot to promote this.\n");
  assert.match(checkRelease(text, "1.1.0", "1.0.0").join(), /\[Unreleased\] must be empty at merge/);
});

test("package.json and the top changelog release must agree (checkChangelog errors come first)", () => {
  assert.match(checkRelease(ready, "1.2.0", "1.0.0").join(), /does not match the top changelog release 1\.1\.0/);
});

test("the desktop app must share the SNL release version", () => {
  assert.deepEqual(checkLinkedVersions("2.0.1", [{ path: "a/package.json", version: "2.0.1" }]), []);
  assert.match(checkLinkedVersions("2.0.1", [{ path: "experiments/snl-desktop/package.json", version: "0.1.48" }]).join(),
    /experiments\/snl-desktop\/package\.json version 0\.1\.48 must equal package\.json 2\.0\.1/);
});

test("sync-versions sets every linked manifest and lockfile and keeps their other fields", () => {
  const root = mkdtempSync(join(tmpdir(), "snl-versions-"));
  try {
    for (const dir of LINKED_PACKAGES) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "package.json"), JSON.stringify({ name: dir, version: "0.1.0", private: true }, null, 2) + "\n");
      writeFileSync(join(root, dir, "package-lock.json"), JSON.stringify({ name: dir, version: "0.1.0", lockfileVersion: 3,
        packages: { "": { name: dir, version: "0.1.0" }, "node_modules/x": { version: "9.9.9" } } }, null, 2) + "\n");
    }
    syncVersions("2.0.1", root);
    assert.deepEqual(checkLinkedVersions("2.0.1", linkedVersions(root)), []);
    const lock = JSON.parse(readFileSync(join(root, LINKED_PACKAGES[0], "package-lock.json"), "utf8"));
    assert.equal(lock.packages["node_modules/x"].version, "9.9.9");
    assert.equal(JSON.parse(readFileSync(join(root, LINKED_PACKAGES[0], "package.json"), "utf8")).private, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
