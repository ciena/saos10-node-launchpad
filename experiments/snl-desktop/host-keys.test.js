import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import { HostKeys, fingerprintOf } from './host-keys.ts';

const privateKey = generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;
const publicKey = ssh2.utils.parseKey(privateKey).getPublicSSH();
const fingerprint = fingerprintOf(publicKey);
const wrong = fingerprintOf(Buffer.from('different host key'));

function pins(port, value = fingerprint, host = '127.0.0.1') {
  return new HostKeys({ hosts: [{ host, port, fingerprints: [value] }] });
}

test('fingerprints use the OpenSSH SHA256 format', () => {
  assert.equal(fingerprintOf(Buffer.from('abc')), 'SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0');
  assert.match(fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
});

test('verify accepts only a pinned key for the endpoint', () => {
  assert.equal(pins(22).verify('127.0.0.1', 22, publicKey), true);
  assert.equal(pins(22, wrong).verify('127.0.0.1', 22, publicKey), false);
  assert.throws(() => pins(22).verify('127.0.0.2', 22, publicKey), /No SSH host key/);
});

test('host-key configuration rejects ambiguous, invalid, untrusted or missing endpoints', async () => {
  assert.throws(() => new HostKeys({ hosts: [] }));
  assert.throws(() => new HostKeys({ hosts: [{ host: '127.0.0.1', port: 830, fingerprints: ['insecure-accept-any'] }] }));
  assert.throws(() => new HostKeys({ hosts: [{ host: '127.0.0.1', port: 830, fingerprints: [fingerprint, fingerprint] }] }));
  assert.throws(() => new HostKeys({ hosts: [
    { host: '::1', port: 830, fingerprints: [fingerprint] },
    { host: '0:0:0:0:0:0:0:1', port: 830, fingerprints: [fingerprint] },
  ] }), /Duplicate/);
  assert.deepEqual(pins(830, fingerprint, '::1').pins('0:0:0:0:0:0:0:1', 830), [fingerprint]);
  assert.throws(() => pins(830).pins('127.0.0.1', 22), /No SSH host key/);
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'snli-pins-'));
  try {
    const path = join(dir, 'pins.json');
    await writeFile(path, JSON.stringify({ hosts: [{ host: '127.0.0.1', port: 830, fingerprints: [fingerprint] }] }), { mode: 0o600 });
    assert.deepEqual(HostKeys.load(path).pins('127.0.0.1', 830), [fingerprint]);
    await chmod(path, 0o666);
    assert.throws(() => HostKeys.load(path), /invalid/);
    await chmod(path, 0o600);
    const link = join(dir, 'link.json');
    await symlink(path, link);
    assert.throws(() => HostKeys.load(link), /invalid/);
    assert.throws(() => HostKeys.load('relative.json'), /absolute/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
