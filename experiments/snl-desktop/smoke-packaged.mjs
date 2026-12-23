import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openPackaged } from './packaged-driver.mjs';

const [executable, ...options] = process.argv.slice(2);
if (!executable || options.some(flag => flag !== '--no-sandbox' && flag !== '--devtools-port')) {
  throw new Error('Usage: node smoke-packaged.mjs /absolute/path/to/snl-desktop [--no-sandbox] [--devtools-port]');
}
// --devtools-port drives the app over a loopback DevTools port instead of
// inherited pipes, for launchers such as the Windows portable executable.
const transport = options.includes('--devtools-port') ? 'port' : 'pipe';
const flags = options.filter(flag => flag !== '--devtools-port');
await access(resolve(executable), constants.X_OK);
const desktopVersion = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).version;
const htmlVersion = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
const work = await mkdtemp(join(await realpath(tmpdir()), 'snli-packaged-'));
const config = join(work, 'config');
await mkdir(config);
const profile = join(work, 'profile');
await mkdir(profile, { mode: 0o700 });
// The inventory credential variables are left unset, so the MultiCFG pull below
// round-trips through IPC and fails before any SSH connection is attempted.
await writeFile(join(profile, 'inventory.json'), JSON.stringify({ devices: [{
  deviceId: 'lab', label: 'Packaged inventory', host: '192.0.2.1',
  credential: { type: 'env', username: 'SNLI_PACKAGED_UNSET_USER', password: 'SNLI_PACKAGED_UNSET_PASSWORD' },
}] }), { mode: 0o600 });
const waitFor = async (check, label, attempts = 100) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${label}`);
};
let driver;
try {
  driver = await openPackaged({ executable: resolve(executable), flags, profile, transport, env: { XDG_CONFIG_HOME: config } });
  const { evaluate, command, exited, version } = driver;
  assert.equal(await evaluate('window.snliDesktop.version()'), desktopVersion, 'packaged app version matches desktop package');
  const titles = {
    '': 'Start', login: 'Initial login', golden: 'Golden configs', terms: 'SAOS fundamentals', l2evc: 'L2 EVC builder',
    l3ip: 'IP interface builder', sat: 'SAT benchmark', validate: 'Config Validator', multicfg: 'MultiCFG Agg',
    cheatsheet: 'CLI cheatsheet', changelog: 'Changelog', instructions: 'Instructions',
  };
  for (const [route, title] of Object.entries(titles)) {
    await evaluate(`location.hash = ${JSON.stringify('#/' + route)}`);
    await waitFor(async () => {
      const ready = await evaluate(`document.title.startsWith(${JSON.stringify(title)})`);
      const footer = await evaluate("document.querySelector('.app-footer')?.textContent");
      return ready && footer?.includes('Ciena SAOS Node Launchpad') && footer.includes(`Desktop - v${desktopVersion}`) && footer.includes(`HTML - v${htmlVersion}`);
    }, `version footer on ${route || 'start'}`);
  }
  assert.equal(await evaluate('typeof window.require'), 'undefined');
  assert.deepEqual(await evaluate('Object.keys(window.snliDesktop).sort()'),
    ['devices', 'multicfg', 'multicfgCancel', 'openProject', 'openWebsite', 'saveStandalone', 'version'],
    'the desktop bridge exposes only the shell and MultiCFG pull');
  assert.equal(await evaluate("!!document.querySelector('.download-html') && !!document.querySelector('[aria-label=\"GitHub project\"]')"), true,
    'packaged native app exposes standalone download and GitHub actions');
  assert.deepEqual((await evaluate('window.snliDesktop.devices()')).devices, [{ deviceId: 'lab', label: 'Packaged inventory' }],
    'isolated profile contains only the test inventory');
  await evaluate("location.hash = '#/l2evc'");
  await waitFor(() => evaluate("!!document.querySelector('#l2-serviceName')"), 'L2 EVC builder');
  await evaluate(`(() => {
    const field = document.querySelector('#l2-serviceName');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'native-smoke');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(() => evaluate("document.body.innerText.includes('fp1_native-smoke')"), 'EVC CLI output after form input');
  assert.equal(await evaluate("document.body.innerText.includes('Send NETCONF') || !!document.querySelector('.command-line-send')"), false,
    'the EVC builder has no device send controls');
  await evaluate("location.hash = '#/multicfg'");
  await waitFor(() => evaluate("document.body.innerText.includes('Pull from live nodes')"), 'MultiCFG online pull panel');
  const pull = await evaluate(`window.snliDesktop.multicfg(crypto.randomUUID(), {
    targets: [{ deviceId: 'lab' }], withDefaults: false, timeoutSeconds: 5 })`);
  assert.equal(pull.results.length, 1);
  assert.equal(pull.results[0].ok, false, 'an inventory device without credentials fails without connecting');
  await command('Page.close');
  const [code, signal] = await exited;
  assert.equal(signal, null);
  assert.equal(code, 0, 'last-window closure exits the packaged app cleanly');
  console.log(`Packaged ${process.platform} app passed: ${version.product}; isolated startup, page routes, restricted bridge, EVC output, MultiCFG pull path, IPC and quit.`);
} catch (error) {
  if (driver) console.error(driver.diagnostics());
  throw error;
} finally {
  await driver?.dispose();
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
