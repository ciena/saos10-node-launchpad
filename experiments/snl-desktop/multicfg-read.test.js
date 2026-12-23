import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import ssh2 from 'ssh2';
import { DesktopMultiCfgService } from './multicfg-read.ts';
import { HostKeys, fingerprintOf } from './host-keys.ts';

const hostKey = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;

const CONFIG = 'system config hostname "PE-1"\r\nbgp instance 65000 router-id 192.0.2.1\r\n';

async function device(reply) {
  const commands = [];
  let authentications = 0;
  const clients = new Set();
  const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {});
    client.on('authentication', context => (authentications++, context.username === 'bad' ? context.reject() : context.accept()));
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', acceptPty => acceptPty());
      session.on('shell', acceptShell => {
        const channel = acceptShell();
        let input = '';
        channel.write('Welcome\r\nPE-1> ');
        channel.on('data', data => {
          input += data.toString();
          while (input.includes('\n')) {
            const index = input.indexOf('\n');
            const command = input.slice(0, index);
            input = input.slice(index + 1);
            commands.push(command);
            const text = reply(command);
            if (text !== null) channel.write(`${command}\r\n${text}PE-1> `);
          }
        });
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    commands,
    port: server.address().port,
    get authentications() { return authentications; },
    async close() {
      for (const client of clients) client.end();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

const request = (extra = {}) => ({
  targets: [{ target: '127.0.0.1' }], username: 'diag', password: 'secret', withDefaults: false, timeoutSeconds: 5, ...extra,
});

const keysFor = port => new HostKeys({ hosts: [{
  host: '127.0.0.1', port, fingerprints: [fingerprintOf(ssh2.utils.parseKey(hostKey).getPublicSSH())],
}] });

test('pull sends only the read-only commands and falls back like the Python tool', async () => {
  const fake = await device(command => command === 'show running config excluding-bootstrap'
    ? '               ^\r\nSHELL PARSER FAILURE: \'excluding-bootstrap\' no matching entry found\r\n' : command === 'show running config' ? CONFIG : '');
  try {
    const service = new DesktopMultiCfgService({ port: fake.port, hostKeys: keysFor(fake.port) });
    const { results } = await service.collect(randomUUID(), request());
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, true);
    assert.equal(results[0].command, 'show running config');
    assert.equal(results[0].fellBack, true);
    assert.match(results[0].output, /hostname "PE-1"/);
    assert.deepEqual(fake.commands, ['set session more off', 'show running config excluding-bootstrap', 'show running config']);
  } finally {
    await fake.close();
  }
});

test('with-defaults is never silently replaced, and each node fails independently', async () => {
  const fake = await device(command => command === 'show running config with-defaults' ? 'syntax error: bad\r\n' : '');
  try {
    const service = new DesktopMultiCfgService({ port: fake.port, hostKeys: keysFor(fake.port) });
    const { results } = await service.collect(randomUUID(), request({ withDefaults: true }));
    assert.equal(results[0].ok, false);
    assert.match(results[0].error, /rejected 'show running config with-defaults'/);
    assert.deepEqual(fake.commands, ['set session more off', 'show running config with-defaults']);

    const mixed = await service.collect(randomUUID(), request({ username: 'bad', targets: [{ target: '127.0.0.1' }, { deviceId: 'missing' }] }));
    assert.deepEqual(mixed.results.map(result => result.ok ? 'ok' : result.error),
      ['SSH authentication failed; check the credentials.', 'Inventory device not found']);
  } finally {
    await fake.close();
  }
});

test('a capture that never returns to the prompt is an error, not partial output', async () => {
  const fake = await device(command => {
    if (command !== 'show running config excluding-bootstrap') return '';
    return null;
  });
  try {
    const service = new DesktopMultiCfgService({ port: fake.port, hostKeys: keysFor(fake.port) });
    const { results } = await service.collect(randomUUID(), request());
    assert.equal(results[0].ok, false);
    assert.match(results[0].error, /did not finish within 5 s/);
  } finally {
    await fake.close();
  }
});

test('pinned host keys are checked before authentication', async () => {
  const fake = await device(command => command.startsWith('show running config') ? CONFIG : '');
  const pinned = fingerprint => new HostKeys({ hosts: [{ host: '127.0.0.1', port: fake.port, fingerprints: [fingerprint] }] });
  try {
    const missing = new DesktopMultiCfgService({ port: fake.port });
    const noKeys = await missing.collect(randomUUID(), request());
    assert.equal(noKeys.results[0].ok, false);
    assert.match(noKeys.results[0].error, /Configure host-keys\.json/);
    assert.equal(fake.authentications, 0);
    const wrong = new DesktopMultiCfgService({ port: fake.port, hostKeys: pinned(fingerprintOf(Buffer.from('other key'))) });
    const rejected = await wrong.collect(randomUUID(), request());
    assert.equal(rejected.results[0].ok, false);
    assert.equal(fake.authentications, 0);
    const publicKey = ssh2.utils.parseKey(hostKey).getPublicSSH();
    const right = new DesktopMultiCfgService({ port: fake.port, hostKeys: pinned(fingerprintOf(publicKey)) });
    const accepted = await right.collect(randomUUID(), request());
    assert.equal(accepted.results[0].ok, true);
  } finally {
    await fake.close();
  }
});

test('requests are validated before any connection', async () => {
  const service = new DesktopMultiCfgService();
  await assert.rejects(service.collect(randomUUID(), { ...request(), username: undefined }));
  await assert.rejects(service.collect(randomUUID(), request({ targets: [{ target: '224.0.0.1' }] })));
  await assert.rejects(service.collect(randomUUID(), request({ targets: [{ target: '127.0.0.1', port: 830 }] })));
  await assert.rejects(service.collect('not-a-uuid', request()));
  service.shutdown();
  await assert.rejects(service.collect(randomUUID(), request()), /Desktop service unavailable/);
});
