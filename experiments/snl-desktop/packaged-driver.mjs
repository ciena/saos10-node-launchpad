import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// transport 'pipe' uses inherited CDP pipes. 'port' uses a loopback DevTools
// port for launchers that do not pass inherited handles to the app, such as
// the Windows portable executable, which extracts and then runs the app.
export async function openPackaged({ executable, flags, profile, env, timeout = 45000, transport = 'pipe' }) {
  if (!['pipe', 'port'].includes(transport)) throw new Error(`Unknown DevTools transport: ${transport}`);
  const pipe = transport === 'pipe';
  const child = spawn(executable, [...flags, pipe ? '--remote-debugging-pipe' : '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe', ...(pipe ? ['pipe', 'pipe'] : [])],
  });
  let diagnostics = '', sequence = 0, buffer = '', socket;
  const pending = new Map();
  const rejectPending = error => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-16000); });
  }
  const receive = raw => {
    try {
      const message = JSON.parse(raw);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
    } catch (error) { rejectPending(error); }
  };
  if (pipe) {
    child.stdio[4].setEncoding('utf8');
    child.stdio[4].on('data', chunk => {
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf('\0')) !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (raw) receive(raw);
      }
    });
    child.stdio[3].on('error', rejectPending);
    child.stdio[4].on('error', rejectPending);
  }
  child.on('error', rejectPending);
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      rejectPending(new Error(`App exited: ${code ?? signal}`));
      resolve([code, signal]);
    });
  });
  // On Windows a launcher's child app survives killing the launcher alone.
  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => {
    rejectPending(new Error('Packaged desktop test timed out'));
    kill();
  }, timeout);
  const command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) return reject(new Error('Packaged app is not running'));
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    const message = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    if (pipe) child.stdio[3].write(message + '\0');
    else socket.send(message);
  });
  const dispose = async () => {
    clearTimeout(timer);
    socket?.close();
    kill();
    await exited;
  };
  try {
    if (!pipe) {
      let active;
      for (let attempt = 0; !active; attempt++) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('Packaged app exited before DevTools started');
        try {
          const lines = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
          if (lines.length === 2) active = lines;
        } catch (error) {
          // Windows reports EBUSY/EPERM while Chromium is still writing the file.
          if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
        }
        if (!active) {
          if (attempt >= 600) throw new Error('DevTools port was not published');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      const [port, path] = active;
      assert.match(port, /^[0-9]+$/);
      assert.match(path, /^\/devtools\/browser\/[A-Za-z0-9-]+$/);
      socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('DevTools WebSocket connection failed')), { once: true });
      });
      socket.addEventListener('message', event => receive(String(event.data)));
      socket.addEventListener('close', () => rejectPending(new Error('DevTools WebSocket closed')));
    }
    const version = await command('Browser.getVersion');
    let target;
    for (let attempt = 0; attempt < 150; attempt++) {
      const { targetInfos } = await command('Target.getTargets');
      target = targetInfos.find(item => item.type === 'page' && item.url.startsWith('snl://app/'));
      if (target) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(target, 'packaged app renderer loaded');
    const { sessionId } = await command('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const evaluate = async expression => {
      const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate("!!window.snliDesktop && !!document.body?.innerText.includes('Ciena SAOS Node Launchpad')")) break;
      if (attempt === 99) throw new Error('Packaged interface did not become ready');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return {
      child, exited, evaluate, version, dispose, diagnostics: () => diagnostics,
      command: (method, params) => command(method, params, sessionId),
    };
  } catch (error) {
    console.error(diagnostics);
    await dispose();
    throw error;
  }
}
