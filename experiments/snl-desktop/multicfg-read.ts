import { StringDecoder } from 'node:string_decoder';
import ssh2 from 'ssh2';
import type { Client, ClientChannel } from 'ssh2';
import { z } from 'zod';
import {
  EXCLUDING_BOOTSTRAP_COMMAND, FALLBACK_COMMAND, WITH_DEFAULTS_COMMAND, endsWithBarePrompt, looksLikeCommandError,
} from '../../src/lib/multicfg.js';
import { unicastHostSchema } from './unicast-host.ts';
import type { HostKeys } from './host-keys.ts';
import { Inventory } from './inventory.ts';

// Read-only running-config collection for the MultiCFG Agg page. Only this
// fixed command set is ever sent; the shell follows TBForge_mca.py online mode.
const SETUP_COMMAND = 'set session more off';
const MAX_NODE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_TARGETS = 50;
const CONCURRENCY = 4;
const SETTLE_MS = 500;
const POLL_MS = 100;
const PAGER = /--\s*more\s*--\s*$/i;

const requestId = z.uuid();
const targetSchema = z.union([
  z.strictObject({ target: unicastHostSchema }),
  z.strictObject({ deviceId: z.string().min(1).max(64) }),
]);
export const multiCfgInput = z.strictObject({
  targets: z.array(targetSchema).min(1).max(MAX_TARGETS),
  username: z.string().min(1).max(256).optional(),
  password: z.string().min(1).max(1024).optional(),
  withDefaults: z.boolean(),
  timeoutSeconds: z.number().int().min(5).max(600),
}).refine(value => value.targets.every(item => 'deviceId' in item) || (value.username && value.password),
  'IP targets require a username and password');

type Connection = { host: string; port: number; username: string; password: string };
export type MultiCfgResult =
  | { target: string; ok: true; command: string; fellBack: boolean; output: string }
  | { target: string; ok: false; error: string };

class CancelledError extends Error {
  constructor() { super('Collection cancelled'); }
}

function failureMessage(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (error instanceof CancelledError) return message;
  if (/SSH host-key file is required/.test(message)) return 'Configure host-keys.json with independently verified SSH host keys before collecting configurations.';
  if (/No SSH host key configured/.test(message)) return 'No SSH host key is pinned for this node on port 22.';
  if (/host.key|verif/i.test(message)) return 'SSH device identity could not be verified. Check the configured pin through a trusted channel.';
  if (/authenticat/i.test(message)) return 'SSH authentication failed; check the credentials.';
  if (/did not finish|limit|rejected/.test(message)) return message;
  if (/timeout|timed out/i.test(message)) return 'SSH connection timed out.';
  return 'SSH connection or read failed.';
}

class ReadShell {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';
  private bytes = 0;
  private lastData = 0;
  private closed?: Error;
  private readonly channel: ClientChannel;
  private readonly cancelled: () => boolean;

  constructor(channel: ClientChannel, cancelled: () => boolean) {
    this.channel = channel;
    this.cancelled = cancelled;
    const receive = (data: Buffer) => {
      this.bytes += data.length;
      if (this.bytes > MAX_NODE_BYTES) {
        this.closed ??= new Error('Device output exceeded the 16 MB per-node limit');
        return;
      }
      this.buffer += this.decoder.write(data);
      this.lastData = Date.now();
      if (PAGER.test(this.buffer.slice(-32))) channel.write(' ');
    };
    channel.on('data', receive);
    channel.stderr.on('data', receive);
    channel.on('close', () => { this.closed ??= new Error('SSH connection closed before the command finished'); });
  }

  // Mirrors TBForge_mca._ssh_send_and_wait: done once the device is back at a
  // bare prompt after a short quiet period; an overall deadline otherwise.
  async send(command: string, timeoutMs: number, requirePrompt: boolean) {
    this.buffer = '';
    this.bytes = 0;
    this.lastData = 0;
    this.channel.write(`${command}\n`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.cancelled()) throw new CancelledError();
      if (this.closed) throw this.closed;
      if (this.lastData && Date.now() - this.lastData > SETTLE_MS && endsWithBarePrompt(this.buffer)) break;
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    if (this.closed) throw this.closed;
    const output = this.buffer + this.decoder.end();
    if (requirePrompt && !endsWithBarePrompt(output)) {
      throw new Error(`'${command}' did not finish within ${Math.round(timeoutMs / 1000)} s (the node never returned to its prompt). Raise the timeout.`);
    }
    return output;
  }
}

async function openShell(connection: Connection, timeoutMs: number, hostKeys?: HostKeys) {
  if (!hostKeys) throw new Error('SSH host-key file is required');
  hostKeys.pins(connection.host, connection.port);
  const client = new ssh2.Client();
  client.on('error', () => undefined);
  try {
    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SSH connection timed out')), timeoutMs);
      client.once('error', error => { clearTimeout(timeout); reject(error); });
      client.once('ready', () => {
        client.shell({ term: 'vt100', rows: 24, cols: 200 }, (error, stream) => {
          clearTimeout(timeout);
          if (error) reject(new Error('SSH interactive shell failed'));
          else resolve(stream);
        });
      });
      client.connect({ ...connection, readyTimeout: timeoutMs, tryKeyboard: false,
        hostVerifier: (key: Buffer) => hostKeys.verify(connection.host, connection.port, key) });
    });
    return { client, channel };
  } catch (error) {
    client.end();
    throw error;
  }
}

export async function collectRunningConfig(connection: Connection, options: {
  withDefaults: boolean; timeoutMs: number; hostKeys?: HostKeys; cancelled?: () => boolean; register?: (client: Client) => void;
}) {
  const { client, channel } = await openShell(connection, options.timeoutMs, options.hostKeys);
  options.register?.(client);
  try {
    const shell = new ReadShell(channel, options.cancelled ?? (() => false));
    await shell.send(SETUP_COMMAND, options.timeoutMs, false);
    if (options.withDefaults) {
      const output = await shell.send(WITH_DEFAULTS_COMMAND, options.timeoutMs, true);
      if (looksLikeCommandError(output, WITH_DEFAULTS_COMMAND)) {
        throw new Error(`The node rejected '${WITH_DEFAULTS_COMMAND}' (not supported on this SAOS release?); collect without defaults.`);
      }
      return { command: WITH_DEFAULTS_COMMAND, fellBack: false, output };
    }
    const output = await shell.send(EXCLUDING_BOOTSTRAP_COMMAND, options.timeoutMs, true);
    if (!looksLikeCommandError(output, EXCLUDING_BOOTSTRAP_COMMAND)) {
      return { command: EXCLUDING_BOOTSTRAP_COMMAND, fellBack: false, output };
    }
    return { command: FALLBACK_COMMAND, fellBack: true, output: await shell.send(FALLBACK_COMMAND, options.timeoutMs, true) };
  } finally {
    channel.close();
    client.end();
  }
}

export class DesktopMultiCfgService {
  private readonly inventory: Inventory;
  private readonly hostKeys?: HostKeys;
  private readonly port: number;
  private active?: { id: string; cancelled: boolean; clients: Set<Client> };
  private stopped = false;

  constructor(options: { inventory?: Inventory; hostKeys?: HostKeys; port?: number } = {}) {
    this.inventory = options.inventory ?? new Inventory();
    this.hostKeys = options.hostKeys;
    this.port = options.port ?? 22;
  }

  async collect(id: unknown, input: unknown): Promise<{ results: MultiCfgResult[] }> {
    const checkedId = requestId.parse(id);
    if (this.stopped) throw new Error('Desktop service unavailable');
    if (this.active) throw new Error('A configuration pull is already in progress');
    const encoded = JSON.stringify(input);
    if (encoded === undefined || Buffer.byteLength(encoded) > 16 * 1024) throw new Error('Invalid or oversized request');
    const request = multiCfgInput.parse(input);
    const active = { id: checkedId, cancelled: false, clients: new Set<Client>() };
    this.active = active;
    const results: MultiCfgResult[] = new Array(request.targets.length);
    let total = 0;
    let next = 0;
    const worker = async () => {
      while (next < request.targets.length) {
        const index = next++;
        const item = request.targets[index];
        const label = 'target' in item ? item.target.trim() : item.deviceId;
        try {
          if (active.cancelled || this.stopped) throw new CancelledError();
          const resolved = 'deviceId' in item ? this.inventory.resolve(item.deviceId)
            : { host: item.target.trim(), username: request.username ?? '', password: request.password ?? '' };
          const connection = { host: resolved.host, port: this.port, username: resolved.username, password: resolved.password };
          const output = await collectRunningConfig(connection, {
            withDefaults: request.withDefaults, timeoutMs: request.timeoutSeconds * 1000, hostKeys: this.hostKeys,
            cancelled: () => active.cancelled || this.stopped, register: client => active.clients.add(client),
          });
          total += Buffer.byteLength(output.output);
          if (total > MAX_TOTAL_BYTES) throw new Error('Collected output exceeded the 100 MB total limit');
          results[index] = { target: connection.host, ok: true, ...output };
        } catch (error) {
          const message = error instanceof Error && /^Inventory /.test(error.message) ? error.message : failureMessage(error);
          results[index] = { target: label, ok: false, error: message };
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, request.targets.length) }, worker));
      if (active.cancelled || this.stopped) throw new Error('Configuration pull cancelled');
      return { results };
    } finally {
      for (const client of active.clients) client.end();
      if (this.active === active) this.active = undefined;
    }
  }

  cancel(id: unknown) {
    const checkedId = requestId.parse(id);
    const active = this.active;
    if (active?.id === checkedId) active.cancelled = true;
  }

  shutdown() {
    this.stopped = true;
    if (this.active) {
      this.active.cancelled = true;
      for (const client of this.active.clients) client.end();
    }
  }
}
