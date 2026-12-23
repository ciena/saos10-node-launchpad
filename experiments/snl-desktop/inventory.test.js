import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inventory } from './inventory.ts';

const item = {
  deviceId: 'lab1', label: 'Lab device', host: '127.0.0.1',
  credential: { type: 'env', username: 'SNLI_TEST_USER', password: 'SNLI_TEST_PASSWORD' },
};

test('inventory lists no credentials and resolves environment references', () => {
  const savedUser = process.env.SNLI_TEST_USER;
  const savedPassword = process.env.SNLI_TEST_PASSWORD;
  process.env.SNLI_TEST_USER = 'user';
  process.env.SNLI_TEST_PASSWORD = 'secret';
  try {
    const inventory = new Inventory({ devices: [item] });
    const listed = inventory.list();
    assert.deepEqual(listed, { devices: [{ deviceId: 'lab1', label: 'Lab device' }] });
    assert.doesNotMatch(JSON.stringify(listed), /SNLI_TEST|secret|127\.0\.0\.1/);
    assert.deepEqual(inventory.resolve('lab1'), { host: '127.0.0.1', username: 'user', password: 'secret' });
    assert.throws(() => inventory.resolve('missing'), /not found/);
    delete process.env.SNLI_TEST_PASSWORD;
    assert.throws(() => inventory.resolve('lab1'), /credential unavailable/);
  } finally {
    if (savedUser === undefined) delete process.env.SNLI_TEST_USER; else process.env.SNLI_TEST_USER = savedUser;
    if (savedPassword === undefined) delete process.env.SNLI_TEST_PASSWORD; else process.env.SNLI_TEST_PASSWORD = savedPassword;
  }
});

test('inventory rejects duplicate IDs and embedded credentials', () => {
  assert.throws(() => new Inventory({ devices: [item, item] }), /Duplicate/);
  assert.throws(() => new Inventory({ devices: [{ ...item, password: 'secret' }] }));
  assert.throws(() => new Inventory({ devices: [{ ...item, credential: { type: 'file', path: 'relative.json' } }] }));
});

test('credential files must be private regular files and inventory loading is bounded', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'snli-inventory-'));
  const credentials = join(dir, 'credentials.json');
  const link = join(dir, 'link.json');
  const inventoryPath = join(dir, 'inventory.json');
  try {
    writeFileSync(credentials, JSON.stringify({ username: 'user', password: 'secret' }), { mode: 0o600 });
    const fileItem = { ...item, credential: { type: 'file', path: credentials } };
    writeFileSync(inventoryPath, JSON.stringify({ devices: [fileItem] }));
    const inventory = Inventory.load(inventoryPath);
    assert.equal(inventory.resolve('lab1').password, 'secret');
    chmodSync(credentials, 0o644);
    assert.throws(() => inventory.resolve('lab1'), /credential unavailable/);
    chmodSync(credentials, 0o600);
    symlinkSync(credentials, link);
    const linked = new Inventory({ devices: [{ ...fileItem, credential: { type: 'file', path: link } }] });
    assert.throws(() => linked.resolve('lab1'), /credential unavailable/);
    writeFileSync(credentials, 'x'.repeat(4097));
    assert.throws(() => inventory.resolve('lab1'), /credential unavailable/);
    writeFileSync(inventoryPath, 'x'.repeat(65537));
    assert.throws(() => Inventory.load(inventoryPath), /invalid|limit/);
  } finally {
    unlinkSync(link);
    unlinkSync(inventoryPath);
    unlinkSync(credentials);
    rmdirSync(dir);
  }
});
