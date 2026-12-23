import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const require = createRequire(import.meta.url);
// These tests need the patched desktop build dependencies (`npm ci` with install
// scripts), so they run only through `npm run test:build-dependencies` in this
// package, not the root `npm test`.
const selected = process.env.npm_lifecycle_event === 'test:build-dependencies';
let gypDir, tar;
if (selected) {
  gypDir = dirname(require.resolve('node-gyp/package.json'));
  tar = createRequire(join(gypDir, 'package.json'))('tar');
}
const skip = selected ? false : 'run with npm run test:build-dependencies in experiments/snl-desktop';
const run = promisify(execFile);

test('node-gyp compatibility patch refuses unexpected versions and source', { skip }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'snli-gyp-patch-'));
  try {
    const patch = join(work, 'patch-node-gyp.mjs');
    await copyFile(new URL('./patch-node-gyp.mjs', import.meta.url), patch);
    const production = { env: { ...process.env, NODE_ENV: 'production' } };
    await run(process.execPath, [patch], production);
    await assert.rejects(run(process.execPath, [patch, '--verify'], production), /Cannot find module/);
    const fakeGyp = join(work, 'node_modules/node-gyp');
    await mkdir(join(fakeGyp, 'lib'), { recursive: true });
    const packagePath = join(fakeGyp, 'package.json');
    const installPath = join(fakeGyp, 'lib/install.js');
    await writeFile(packagePath, JSON.stringify({ version: '12.4.0' }));
    await writeFile(installPath, '              tar.extract({\n                strip: 1,');
    await assert.rejects(run(process.execPath, [patch, '--verify']), /compatibility patch is missing/);
    await run(process.execPath, [patch]);
    await run(process.execPath, [patch]);
    await run(process.execPath, [patch, '--verify']);
    await writeFile(installPath, 'unexpected source');
    await assert.rejects(run(process.execPath, [patch]), /compatibility patch is missing/);
    await writeFile(packagePath, JSON.stringify({ version: '99.0.0' }));
    await assert.rejects(run(process.execPath, [patch]), /Unexpected node-gyp version/);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('electron-builder creates and extracts tar archives with tar 8', { skip }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'snli-builder-tar-'));
  try {
    const source = join(work, 'source');
    await mkdir(source);
    await writeFile(join(source, 'fixture.txt'), 'builder fixture\n');
    await symlink('fixture.txt', join(source, 'fixture-link'));
    const archive = join(work, 'fixture.tar.gz');
    const builderTar = require('app-builder-lib/out/targets/archive.js').tar;
    await builderTar({
      compression: 'store', format: 'tar.gz', outFile: archive, dirToArchive: source,
      isMacApp: false, tempDirManager: { getTempFile: async () => join(work, 'intermediate.tar') },
    });
    const output = join(work, 'output');
    await require('app-builder-lib/out/util/electronGet.js').extractArchive(archive, output);
    assert.equal(await readFile(join(output, 'fixture.txt'), 'utf8'), 'builder fixture\n');
    assert.equal(await readlink(join(output, 'fixture-link')), 'fixture.txt');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('desktop builder consumers use patched plist and round-trip app metadata', { skip }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'snl-builder-plist-'));
  try {
    for (const consumer of ['app-builder-lib', '@electron/osx-sign', '@electron/universal']) {
      const plist = createRequire(require.resolve(consumer))('plist');
      assert.equal(typeof plist.parse, 'function', consumer);
      assert.equal(typeof plist.build, 'function', consumer);
      assert.equal(createRequire(require.resolve(consumer)).resolve('plist'), require.resolve('plist'));
    }
    const metadata = {
      CFBundleIdentifier: 'com.example.snl',
      CFBundleVersion: '1.2.3',
      LSUIElement: false,
      CFBundleDocumentTypes: [{ CFBundleTypeExtensions: ['snl', 'json'] }],
    };
    const plistFile = join(work, 'Info.plist');
    const { savePlistFile, parsePlistFile } = require('app-builder-lib/out/util/plist.js');
    await savePlistFile(plistFile, metadata);
    assert.deepEqual(await parsePlistFile(plistFile), metadata);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('node-gyp installs local and streamed tar 8 headers and rejects a bad checksum', { skip }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'snli-node-gyp-'));
  let server;
  try {
    const source = join(work, 'source');
    await mkdir(join(source, 'node-v24.13.1/include/node'), { recursive: true });
    await writeFile(join(source, 'node-v24.13.1/include/node/test.h'), 'header fixture\n');
    const archive = join(work, 'headers.tar.gz');
    await tar.create({ cwd: source, file: archive, gzip: true }, ['node-v24.13.1']);
    const bytes = await readFile(archive);
    const hash = createHash('sha256').update(bytes).digest('hex');
    // node-gyp also downloads and verifies node.lib on Windows.
    const lib = Buffer.from('node.lib fixture\n');
    const libHash = createHash('sha256').update(lib).digest('hex');
    let badChecksum = false;
    let truncated = false;
    server = createServer((request, response) => {
      if (request.url === '/v24.13.1/node-v24.13.1-headers.tar.gz') {
        response.end(truncated ? bytes.subarray(0, 24) : bytes);
      } else if (request.url === `/v24.13.1/win-${process.arch}/node.lib`) {
        response.end(lib);
      } else if (request.url === '/v24.13.1/SHASUMS256.txt') {
        response.end(`${badChecksum ? '0'.repeat(64) : hash}  node-v24.13.1-headers.tar.gz\n${libHash}  win-${process.arch}/node.lib\n`);
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const baseArgs = [join(gypDir, 'bin/node-gyp.js'), 'install', '--target=24.13.1'];
    const options = { timeout: 30000, env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } };
    const localDir = join(work, 'local');
    await run(process.execPath, [...baseArgs, `--devdir=${localDir}`, `--tarball=${archive}`], options);
    const streamedDir = join(work, 'streamed');
    const dist = `--dist-url=http://127.0.0.1:${server.address().port}`;
    await run(process.execPath, [...baseArgs, `--devdir=${streamedDir}`, dist], options);
    for (const dir of [localDir, streamedDir]) {
      assert.equal(await readFile(join(dir, '24.13.1/include/node/test.h'), 'utf8'), 'header fixture\n');
    }
    badChecksum = true;
    await assert.rejects(
      run(process.execPath, [...baseArgs, `--devdir=${join(work, 'invalid')}`, dist], options),
      error => /checksum/i.test(error.stderr),
    );
    badChecksum = false;
    truncated = true;
    await assert.rejects(run(process.execPath, [...baseArgs, `--devdir=${join(work, 'truncated')}`, dist], options));
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(work, { recursive: true, force: true });
  }
});
