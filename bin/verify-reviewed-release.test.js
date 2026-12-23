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
const tree = 'b'.repeat(40);
const hash = data => createHash('sha256').update(data).digest('hex');

function fixture(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'snl-reviewed-release-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = join(tmp, 'bin'), remote = join(tmp, 'remote');
  mkdirSync(bin); mkdirSync(remote);
  writeFileSync(join(bin, 'git'), `#!/bin/bash
case "$1" in
  fetch) exit 0 ;;
  rev-parse)
    if [[ "$2" == HEAD ]]; then echo "$TEST_HEAD"
    elif [[ "$2" == 'HEAD^{tree}' ]]; then echo "$TEST_TREE"
    else echo "$TEST_TAG_COMMIT"; fi ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
set -e
case "$2" in
  view)
    if [[ "$*" == *isDraft* ]]; then echo "\${TEST_DRAFT:-true}"; else ls -1 "$TEST_REMOTE"; fi ;;
  download) cp "$TEST_REMOTE/"* "$5/" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  for (const suffix of ['mac-arm64.dmg', 'win-x64-portable.exe', 'linux-x64.tar.gz']) {
    const name = `Ciena-SAOS-Node-Launchpad-${version}-${suffix}`;
    writeFileSync(join(remote, name), suffix);
    writeFileSync(join(remote, `${name}.sha256`), `${hash(suffix)}  ${name}\n`);
  }
  for (const name of [
    `saos10-node-launchpad-v${version}.html`,
    `saos10-node-launchpad-v${version}.zip`,
    'Ciena-SAOS-Node-Launchpad-Install-Instructions.txt',
  ]) writeFileSync(join(remote, name), name);
  const manifest = readdirSync(remote).sort().map(name =>
    `${hash(readFileSync(join(remote, name)))}  ${name}\n`).join('');
  writeFileSync(join(remote, 'SHA256SUMS.txt'), manifest);
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_HEAD: commit,
    TEST_TAG_COMMIT: commit, TEST_TREE: tree, TEST_REMOTE: remote,
  };
  const run = (overrides = {}, manifestHash = hash(manifest), reviewedTree = tree) =>
    spawnSync('bash', ['bin/verify-reviewed-release.sh', `v${version}`, commit, reviewedTree, manifestHash], {
      cwd: root, encoding: 'utf8', env: { ...env, ...overrides },
    });
  return { remote, run };
}

test('accepts a complete draft matching the inspected tree and manifest', t => {
  const { run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test('rejects a different source tree, tag, published release or manifest', t => {
  const { run } = fixture(t);
  assert.notEqual(run({}, hash('other'), tree).status, 0);
  assert.notEqual(run({}, hash('other'), 'c'.repeat(40)).status, 0);
  assert.notEqual(run({ TEST_TAG_COMMIT: 'c'.repeat(40) }).status, 0);
  assert.notEqual(run({ TEST_DRAFT: 'false' }).status, 0);
});

test('rejects missing, extra or altered assets before publication', t => {
  const { remote, run } = fixture(t);
  const file = join(remote, `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz`);
  const original = readFileSync(file);
  writeFileSync(file, 'changed');
  assert.notEqual(run().status, 0);
  writeFileSync(file, original);
  writeFileSync(join(remote, 'extra.txt'), 'unexpected');
  assert.notEqual(run().status, 0);
  rmSync(join(remote, 'extra.txt'));
  rmSync(file);
  assert.notEqual(run().status, 0);
});

test('rejects an incorrect sidecar even when it is included in the manifest', t => {
  const { remote, run } = fixture(t);
  const sidecar = join(remote, `Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz.sha256`);
  writeFileSync(sidecar, `${'0'.repeat(64)}  Ciena-SAOS-Node-Launchpad-${version}-linux-x64.tar.gz\n`);
  const manifest = readdirSync(remote).filter(name => name !== 'SHA256SUMS.txt').sort().map(name =>
    `${hash(readFileSync(join(remote, name)))}  ${name}\n`).join('');
  writeFileSync(join(remote, 'SHA256SUMS.txt'), manifest);
  const result = run({}, hash(manifest));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum sidecar/);
});
