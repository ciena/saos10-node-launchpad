import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertWindowsPrivate, isPrivateSddl, makeWindowsPrivateDirectory } from './windows-acl.ts';

const user = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const owner = `O:${user}G:${user}`;
test('private SDDL allows only the user, SYSTEM and Administrators', () => {
  assert.equal(isPrivateSddl(`${owner}D:P(A;OICI;FA;;;${user})`, user), true);
  assert.equal(isPrivateSddl(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${user})`, user), true);
  assert.equal(isPrivateSddl(`D:AI(A;ID;FA;;;S-1-5-18)(A;ID;FA;;;S-1-5-32-544)(A;ID;FA;;;${user})`, user), true);
  assert.equal(isPrivateSddl(`D:(D;;FA;;;WD)(A;;FA;;;${user})`, user), true, 'deny entries never widen access');
  assert.equal(isPrivateSddl(`D:AI(A;OICIIOID;GA;;;CO)(A;ID;FA;;;${user})`, user), true, 'inherit-only entries do not apply');
  assert.equal(isPrivateSddl(`D:P(A;;FA;;;${user})S:(ML;;NW;;;LW)`, user), true);
  assert.equal(isPrivateSddl('D:P(A;;FA;;;LA)', 'S-1-5-21-1-2-3-500'), true);
});

test('private SDDL rejects broader, unknown or malformed access', () => {
  for (const trustee of ['WD', 'AU', 'BU', 'IU', 'S-1-5-21-1111111111-2222222222-3333333333-1002', 'LA']) {
    assert.equal(isPrivateSddl(`D:P(A;;FA;;;${user})(A;;FR;;;${trustee})`, user), false, trustee);
  }
  assert.equal(isPrivateSddl(`${owner}D:NO_ACCESS_CONTROL`, user), false);
  assert.equal(isPrivateSddl(`${owner}`, user), false, 'missing DACL grants everyone access');
  assert.equal(isPrivateSddl(`D:P(XA;;FA;;;${user};(x))`, user), false, 'conditional entries are not trusted');
  assert.equal(isPrivateSddl(`D:P(OA;;FA;;;${user})`, user), false);
  assert.equal(isPrivateSddl(`D:P(A;;FA;;;${user})junk`, user), false);
  assert.equal(isPrivateSddl(`D:P(A;;FA;;)`, user), false);
  assert.equal(isPrivateSddl(`D:P(A;oi;FA;;;${user})`, user), false);
});

test('Windows private storage is enforced with ACLs', { skip: process.platform !== 'win32' }, () => {
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'snli-acl-test-'));
  try {
    const directory = join(work, 'snli');
    mkdirSync(directory);
    makeWindowsPrivateDirectory(directory);
    const file = join(directory, 'private.json');
    writeFileSync(file, '{}');
    assertWindowsPrivate(file, 'File');
    const widened = join(work, 'widened');
    mkdirSync(widened);
    makeWindowsPrivateDirectory(widened);
    execFileSync('icacls', [widened, '/grant', '*S-1-1-0:(OI)(CI)R', '/q'], { windowsHide: true });
    assert.throws(() => assertWindowsPrivate(widened, 'Directory'), /private to the current Windows user/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
