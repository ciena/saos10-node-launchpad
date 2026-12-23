import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { unicastHostSchema } from './unicast-host.ts';
import { readLocalFile } from './inventory.ts';

const fingerprint = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/).refine(value =>
  Buffer.from(value.slice(7), 'base64').toString('base64').replace(/=$/, '') === value.slice(7),
  'Invalid SHA-256 fingerprint');
const config = z.strictObject({
  hosts: z.array(z.strictObject({
    host: unicastHostSchema,
    port: z.number().int().min(1).max(65535),
    fingerprints: z.array(fingerprint).min(1).max(8),
  })).min(1).max(200),
});

function address(host: string) {
  return isIP(host) === 6 ? new URL(`http://[${host}]/`).hostname.slice(1, -1) : host;
}

export class HostKeys {
  private readonly entries = new Map<string, readonly string[]>();

  constructor(input: unknown) {
    for (const entry of config.parse(input).hosts) {
      const key = `${address(entry.host)}|${entry.port}`;
      if (this.entries.has(key)) throw new Error('Duplicate host-key endpoint');
      if (new Set(entry.fingerprints).size !== entry.fingerprints.length) throw new Error('Duplicate host-key fingerprint');
      this.entries.set(key, [...entry.fingerprints]);
    }
  }

  static load(path: string) {
    if (!isAbsolute(path)) throw new Error('Host-key file path must be absolute');
    try {
      return new HostKeys(JSON.parse(readLocalFile(path, 64 * 1024, true)) as unknown);
    } catch (error) {
      throw new Error('Host-key file is missing, invalid, or exceeds the size limit', { cause: error });
    }
  }

  pins(host: string, port: number): readonly string[] {
    const pins = this.entries.get(`${address(host)}|${port}`);
    if (!pins) throw new Error('No SSH host key configured for this endpoint');
    return pins;
  }

  verify(host: string, port: number, key: Buffer): boolean {
    return this.pins(host, port).includes(fingerprintOf(key));
  }
}

export function fingerprintOf(key: Buffer) {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}
