import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Windows has no POSIX mode bits, so "private" means the DACL grants access only
// to the current user, SYSTEM and the local Administrators group (the Windows
// equivalent of 0600/0700 plus root). Checks use SIDs, never localized names.
const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';
const ALIASES: Record<string, string> = { SY: SYSTEM, BA: ADMINISTRATORS };
const system32 = (name: string) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);
let userSid: string | undefined;

function parseUserSid(output: string) {
  const sid = /"(S-1-[0-9]+(?:-[0-9]+)+)"\s*$/.exec(output.trim())?.[1];
  if (!sid) throw new Error('Unable to determine the current Windows user');
  return sid;
}

function currentUserSid() {
  userSid ??= parseUserSid(execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }));
  return userSid;
}

// Returns true only when every access-allowed ACE that applies to the object
// itself names the given user, SYSTEM or Administrators. Deny ACEs are allowed;
// inherit-only ACEs do not apply to the object and children are checked on use.
export function isPrivateSddl(sddl: string, sid: string): boolean {
  const start = sddl.indexOf('D:');
  if (start === -1) return false;
  const end = sddl.indexOf('S:', start);
  const dacl = sddl.slice(start + 2, end === -1 ? undefined : end).trim();
  const flags = /^[A-Z_]*/.exec(dacl)![0];
  if (flags.includes('NO_ACCESS_CONTROL')) return false;
  const aces = dacl.slice(flags.length);
  if (!/^(?:\([^()]*\))*$/.test(aces)) return false;
  const allowed = new Set([sid, SYSTEM, ADMINISTRATORS]);
  for (const [, ace] of aces.matchAll(/\(([^()]*)\)/g)) {
    const fields = ace.split(';');
    if (fields.length < 6) return false;
    const [type, aceFlags] = fields;
    if (type === 'D' || type === 'OD') continue;
    if (type !== 'A') return false;
    if (!/^(?:[A-Z]{2})*$/.test(aceFlags)) return false;
    if (aceFlags.match(/[A-Z]{2}/g)?.includes('IO')) continue;
    // LA is how SDDL abbreviates the built-in Administrator account (RID 500).
    const trustee = fields[5] === 'LA' && sid.endsWith('-500') ? sid : ALIASES[fields[5]] ?? fields[5];
    if (!allowed.has(trustee)) return false;
  }
  return true;
}

function sddlFromSave(path: string, contents: Buffer) {
  const lines = contents.toString('utf16le').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  if (lines.length !== 2) throw new Error(`Unable to read Windows permissions for ${path}`);
  return lines[1];
}

function failure(label: string) {
  return new Error(`${label} must be private to the current Windows user (only the user, SYSTEM and Administrators may have access)`);
}

export function assertWindowsPrivate(path: string, label: string) {
  const work = mkdtempSync(join(tmpdir(), 'snli-acl-'));
  try {
    const saved = join(work, 'acl');
    execFileSync(system32('icacls.exe'), [path, '/save', saved, '/q'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    if (!isPrivateSddl(sddlFromSave(path, readFileSync(saved)), currentUserSid())) throw failure(label);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Replaces inherited access with explicit full control for the current user,
// SYSTEM and Administrators only; new files inside inherit these entries.
export function makeWindowsPrivateDirectory(path: string) {
  const grant = (sid: string) => `*${sid}:(OI)(CI)F`;
  execFileSync(system32('icacls.exe'), [path, '/inheritance:r',
    '/grant:r', grant(currentUserSid()), grant(SYSTEM), grant(ADMINISTRATORS), '/q'],
  { stdio: 'ignore', windowsHide: true, timeout: 15000 });
  assertWindowsPrivate(path, 'Directory');
}
