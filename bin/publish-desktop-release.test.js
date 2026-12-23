import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'))).version;
const commit = 'a'.repeat(40);

function fixture(t, artifactCommit = commit) {
  const tmp = mkdtempSync(join(tmpdir(), 'snli-release-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = join(tmp, 'bin'), artifacts = join(tmp, 'artifacts'), remote = join(tmp, 'remote');
  for (const dir of [bin, artifacts, remote]) mkdirSync(dir);
  writeFileSync(join(bin, 'git'), `#!/bin/bash
case "$1" in
  fetch) exit 0 ;;
  rev-parse) if [[ "$2" == HEAD ]]; then echo "$TEST_HEAD"; else echo "$TEST_TAG_COMMIT"; fi ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
set -e
case "$2" in
  view)
    if [[ "$*" == *isDraft* ]]; then echo "\${TEST_DRAFT:-true}"; else ls -1 "$TEST_REMOTE"; fi ;;
  upload) cp "$4" "$TEST_REMOTE/" ;;
  download) cp "$TEST_REMOTE/$5" "$7/$5" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  for (const [platform, name] of [
    ['Linux-X64', `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz`],
    ['macOS-ARM64', `Ciena-SAOS-Node-Launchpad-${version}-mac-arm64.dmg`],
    ['Windows-X64', `Ciena-SAOS-Node-Launchpad-${version}-win-x64-portable.exe`],
  ]) {
    const dir = join(artifacts, `snl-desktop-${platform}-${artifactCommit}`, 'output');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), platform);
    const hash = createHash('sha256').update(platform).digest('hex');
    writeFileSync(join(dir, `${name}.sha256`), `${hash}  ${name}\n`);
    if (platform === 'Windows-X64') writeFileSync(join(dir, 'Install Instructions.txt'), 'instructions\n');
  }
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_HEAD: commit, TEST_TAG_COMMIT: commit, TEST_REMOTE: remote };
  const run = (overrides = {}) => spawnSync('bash', ['bin/publish-desktop-release.sh', `v${version}`, commit, artifacts, artifactCommit], {
    cwd: root, encoding: 'utf8', env: { ...env, ...overrides },
  });
  return { artifacts, remote, run };
}

test('publishes the three verified bundles and safely retries identical assets', t => {
  const { remote, run } = fixture(t);
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(remote).sort(), [
    `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz`,
    `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz.sha256`,
    `Ciena-SAOS-Node-Launchpad-${version}-mac-arm64.dmg`,
    `Ciena-SAOS-Node-Launchpad-${version}-mac-arm64.dmg.sha256`,
    `Ciena-SAOS-Node-Launchpad-${version}-win-x64-portable.exe`,
    `Ciena-SAOS-Node-Launchpad-${version}-win-x64-portable.exe.sha256`,
    'Ciena-SAOS-Node-Launchpad-Install-Instructions.txt',
  ].sort());
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readdirSync(remote).length, 7);
});

test('uploads reviewed artifacts named for a different build commit', t => {
  const { remote, run } = fixture(t, 'c'.repeat(40));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readdirSync(remote).length, 7);
});

test('rejects a mismatched tag and a corrupt bundle before uploading', t => {
  const { artifacts, remote, run } = fixture(t);
  assert.notEqual(run({ TEST_TAG_COMMIT: 'b'.repeat(40) }).status, 0);
  assert.notEqual(run({ TEST_DRAFT: 'false' }).status, 0);
  const file = join(artifacts, `snl-desktop-Linux-X64-${commit}`, 'output', `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz`);
  writeFileSync(file, 'corrupted');
  assert.notEqual(run().status, 0);
  assert.deepEqual(readdirSync(remote), []);
});

test('desktop workflow keeps private artifact handoff without publishing public PR binaries', () => {
  const desktop = readFileSync(join(root, '.github/workflows/desktop.yml'), 'utf8');
  const release = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
  assert.match(desktop, /^  pull_request:\n    branches: \[main\]/m);
  assert.match(desktop, /^  workflow_call:/m);
  assert.match(desktop, /name: snl-desktop-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ inputs\.commit \|\| github\.sha \}\}/);
  assert.match(desktop, /retention-days: 14/);
  assert.match(desktop, /pattern: snl-desktop-\*-\$\{\{ inputs\.commit \}\}/);
  assert.match(desktop, /github\.event_name != 'pull_request' \|\| github\.event\.repository\.private/);
  assert.match(release, /bin\/verify-reviewed-release\.sh/);
  assert.doesNotMatch(release, /uses: \.\/\.github\/workflows\/desktop\.yml/);
});

test('refuses conflicting existing assets before uploading any new files', t => {
  const { remote, run } = fixture(t);
  const name = `Ciena-SAOS-Node-Launchpad-${version}-win-x64-portable.exe`;
  writeFileSync(join(remote, name), 'different');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing to overwrite/);
  assert.deepEqual(readdirSync(remote), [name]);
});
