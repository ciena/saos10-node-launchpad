import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { assertWindowsPrivate } from './windows-acl.ts';

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const credential = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('env'), username: envName, password: envName }),
  z.strictObject({ type: z.literal('file'), path: z.string().max(4096).refine(isAbsolute) }),
]);
const device = z.strictObject({
  deviceId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
  label: z.string().min(1).max(128),
  host: z.string().min(1).max(45),
  port: z.number().int().min(1).max(65535).optional(),
  credential,
});
const inventorySchema = z.strictObject({ devices: z.array(device).max(100) });
const secretSchema = z.strictObject({
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
});
type Device = z.infer<typeof device>;

export function readLocalFile(path: string, limit: number, privateFile: boolean): string {
  const windows = process.platform === 'win32';
  if (privateFile && windows && !lstatSync(path).isFile()) throw new Error('Invalid local file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || (privateFile && !windows &&
      ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())))) {
      throw new Error('Invalid local file');
    }
    if (privateFile && windows) assertWindowsPrivate(path, 'Private file');
    const contents = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < contents.length) {
      const count = readSync(fd, contents, length, contents.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new Error('Local file exceeds limit');
    return contents.toString('utf8', 0, length);
  } finally {
    closeSync(fd);
  }
}

export class Inventory {
  private readonly devices: Map<string, Device>;

  constructor(input: unknown = { devices: [] }) {
    const parsed = inventorySchema.parse(input);
    this.devices = new Map(parsed.devices.map(item => [item.deviceId, item]));
    if (this.devices.size !== parsed.devices.length) throw new Error('Duplicate inventory device ID');
  }

  static load(path: string) {
    try {
      return new Inventory(JSON.parse(readLocalFile(path, 64 * 1024, false)));
    } catch {
      throw new Error('Inventory file is missing, invalid, or exceeds the size limit');
    }
  }

  list() {
    return { devices: [...this.devices.values()].map(({ deviceId, label }) => ({ deviceId, label })) };
  }

  resolve(deviceId: string) {
    const item = this.devices.get(deviceId);
    if (!item) throw new Error('Inventory device not found');
    let secret: z.infer<typeof secretSchema>;
    try {
      const source = item.credential;
      const value = source.type === 'env'
        ? { username: process.env[source.username], password: process.env[source.password] }
        : JSON.parse(readLocalFile(source.path, 4096, true)) as unknown;
      secret = secretSchema.parse(value);
    } catch {
      throw new Error('Inventory credential unavailable or invalid');
    }
    return { host: item.host, ...(item.port === undefined ? {} : { port: item.port }), ...secret };
  }
}
