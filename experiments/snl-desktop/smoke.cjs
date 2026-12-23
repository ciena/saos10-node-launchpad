const assert = require('node:assert/strict');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');

const userData = mkdtempSync(join(realpathSync.native(os.tmpdir()), 'snli-electron-smoke-'));
let messageBoxes = 0;
dialog.showMessageBox = async () => {
  messageBoxes++;
  throw new Error('Unexpected native dialog');
};
let saveChoice = { canceled: true };
let openedUrl;
let failOpen = false;
dialog.showSaveDialog = async (_window, options) => {
  const { version } = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
  assert.equal(options.defaultPath, `saos10-node-launchpad-v${version}.html`);
  return saveChoice;
};
shell.openExternal = async url => {
  if (failOpen) throw new Error('simulated browser failure');
  openedUrl = url;
};
const legacyProfile = process.argv.includes('--test-legacy-profile');
if (legacyProfile) {
  app.setPath('appData', userData);
  const profile = join(userData, 'SNL Interactive');
  mkdirSync(profile);
  writeFileSync(join(profile, 'inventory.json'), JSON.stringify({ devices: [{
    deviceId: 'legacy', label: 'Legacy inventory', host: '192.0.2.1',
    credential: { type: 'env', username: 'SNLI_SMOKE_USER', password: 'SNLI_SMOKE_PASSWORD' },
  }] }));
}
else {
  app.setPath('userData', userData);
  // Host-key pins must be a private file; Windows ACLs are covered by windows-acl.test.js.
  if (process.platform !== 'win32') writeFileSync(join(userData, 'host-keys.json'), JSON.stringify({ hosts: [
    { host: '192.0.2.10', port: 22, fingerprints: [`SHA256:${'A'.repeat(43)}`] },
  ] }), { mode: 0o600 });
}
// Chromium may still hold profile files on Windows at exit; an uncaught error
// here opens a blocking main-process error dialog, so cleanup is best effort.
process.on('exit', () => { try { rmSync(userData, { recursive: true, force: true }); } catch {} });
require('./dist/main.cjs');
assert.equal(app.getName(), 'Ciena SAOS Node Launchpad');
assert.equal(app.getPath('userData'), legacyProfile ? join(userData, 'SNL Interactive') : userData,
  'rename preserves the legacy default or explicitly selected profile');

const timer = setTimeout(() => {
  console.error('Desktop smoke test timed out');
  app.exit(1);
}, 30000);

app.whenReady().then(async () => {
  const waitFor = async (check, label) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const win = BrowserWindow.getAllWindows()[0];
  assert.ok(win, 'desktop window exists');
  if (win.webContents.isLoading()) {
    await new Promise((resolve, reject) => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', (_event, code, message) => reject(new Error(`${code}: ${message}`)));
    });
  }
  await waitFor(() => win.webContents.executeJavaScript("!!document.querySelector('.app-shell')"), 'app rendering');
  const result = await win.webContents.executeJavaScript(`(async () => {
    const bridge = window.snliDesktop;
    const invalid = await bridge.multicfg(crypto.randomUUID(), { targets: [] }).then(() => '', error => error.message);
    return {
      title: document.title,
      body: document.body.innerText,
      protocol: location.protocol,
      hasNode: typeof window.require !== 'undefined',
      methods: Object.keys(bridge).sort(),
      devices: await bridge.devices(),
      invalid,
    };
  })()`);
  assert.equal(result.protocol, 'snl:');
  assert.match(result.title, /Ciena SAOS Node Launchpad/);
  assert.match(result.body, /Ciena SAOS Node Launchpad/);
  assert.equal(result.hasNode, false);
  assert.deepEqual(result.methods, ['devices', 'multicfg', 'multicfgCancel', 'openProject', 'openWebsite', 'saveStandalone', 'version']);
  assert.match(result.invalid, /Provide valid node IP addresses/);
  assert.equal(await win.webContents.executeJavaScript('window.snliDesktop.version()'), app.getVersion());
  await waitFor(() => win.webContents.executeJavaScript(
    `document.querySelector('.app-footer')?.textContent.includes(${JSON.stringify(`Desktop - v${app.getVersion()}`)})`,
  ), 'desktop version footer');
  assert.ok(Array.isArray(result.devices.devices));
  if (legacyProfile) assert.deepEqual(result.devices.devices,
    [{ deviceId: 'legacy', label: 'Legacy inventory' }],
    'rename loads inventory from the pre-existing profile');
  assert.equal(win.webContents.getLastWebPreferences().contextIsolation, true);
  assert.equal(win.webContents.getLastWebPreferences().sandbox, true);
  await win.webContents.executeJavaScript("localStorage.setItem('snl-theme', 'dark')");
  const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await reloaded;
  assert.equal(await win.webContents.executeJavaScript('document.documentElement.dataset.theme'), 'dark');
  await waitFor(() => win.webContents.executeJavaScript(
    `document.querySelector('.app-footer')?.textContent.includes(${JSON.stringify(`Desktop - v${app.getVersion()}`)})`,
  ), 'desktop version footer after reload');
  const second = new BrowserWindow({ show: false, webPreferences: {
    preload: join(__dirname, 'dist/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  await second.loadURL('snl://app/');
  const rejected = await second.webContents.executeJavaScript(
    'window.snliDesktop.devices().then(() => false, () => true)',
  );
  assert.equal(rejected, true, 'another renderer cannot call the desktop service');
  assert.equal(await second.webContents.executeJavaScript(
    'window.snliDesktop.version().then(() => false, () => true)',
  ), true, 'another renderer cannot request the desktop version');
  await waitFor(() => second.webContents.executeJavaScript(
    "document.querySelector('.app-footer')?.textContent.includes('Desktop version unavailable')",
  ), 'desktop version failure is visible');
  assert.equal(await second.webContents.executeJavaScript(
    "window.snliDesktop.multicfg(crypto.randomUUID(), {}).then(() => false, () => true)",
  ), true, 'another renderer cannot pull running configurations');
  assert.equal(await second.webContents.executeJavaScript(
    'window.snliDesktop.saveStandalone().then(() => false, () => true)',
  ), true, 'another renderer cannot save the standalone file');
  assert.equal(await second.webContents.executeJavaScript(
    'window.snliDesktop.openProject().then(() => false, () => true)',
  ), true, 'another renderer cannot open external links');
  assert.equal(await second.webContents.executeJavaScript(
    "window.snliDesktop.openWebsite('https://my.ciena.com').then(() => false, () => true)",
  ), true, 'another renderer cannot open website links');
  second.destroy();
  await waitFor(() => win.webContents.executeJavaScript("!!document.querySelector('.download-html')"), 'native header actions');
  assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('[aria-label=\"GitHub project\"]')"), true);
  assert.deepEqual(await win.webContents.executeJavaScript('window.snliDesktop.saveStandalone()'), { saved: false });
  const savedHtml = join(userData, 'saved.html');
  saveChoice = { canceled: false, filePath: savedHtml };
  await win.webContents.executeJavaScript("document.querySelector('.download-html').click()");
  await waitFor(() => win.webContents.executeJavaScript("document.body.innerText.includes('Standalone HTML saved.')"), 'standalone save notification');
  assert.deepEqual(readFileSync(savedHtml), readFileSync(join(__dirname, 'dist/standalone.html')));
  assert.match(readFileSync(savedHtml, 'utf8'), /<script type="module">/);
  assert.doesNotMatch(readFileSync(savedHtml, 'utf8'), /(?:src|href)="\.\/assets\//);
  saveChoice = { canceled: false, filePath: join(userData, 'missing-directory', 'saved.html') };
  await win.webContents.executeJavaScript("document.querySelector('.download-html').click()");
  await waitFor(() => win.webContents.executeJavaScript("document.body.innerText.includes('Unable to save standalone HTML:')"), 'standalone save error');
  await win.webContents.executeJavaScript("document.querySelector('[aria-label=\"GitHub project\"]').click()");
  await waitFor(() => openedUrl !== undefined, 'GitHub action');
  assert.equal(openedUrl, 'https://github.com/ciena/saos10-node-launchpad');
  await win.webContents.executeJavaScript("window.snliDesktop.openProject('https://example.com')");
  assert.equal(openedUrl, 'https://github.com/ciena/saos10-node-launchpad', 'renderer cannot choose an external URL');
  assert.equal(await win.webContents.executeJavaScript(
    "window.snliDesktop.openWebsite('https://example.com').then(() => false, () => true)",
  ), true, 'website opener rejects unlisted URLs');
  await win.webContents.executeJavaScript("location.hash = '#/websites'");
  await waitFor(() => win.webContents.executeJavaScript("!!document.querySelector('[data-testid=\"websites\"] h2 a')"), 'websites page');
  await win.webContents.executeJavaScript("document.querySelector('[data-testid=\"websites\"] h2 a').click()");
  await waitFor(() => openedUrl === 'https://my.ciena.com', 'website opens in system browser');
  failOpen = true;
  await win.webContents.executeJavaScript("document.querySelector('[data-testid=\"websites\"] h2 a').click()");
  await waitFor(() => win.webContents.executeJavaScript("document.body.innerText.includes('Unable to open website:')"), 'website open error');
  failOpen = false;
  failOpen = true;
  await win.webContents.executeJavaScript("document.querySelector('[aria-label=\"GitHub project\"]').click()");
  await waitFor(() => win.webContents.executeJavaScript("document.body.innerText.includes('Unable to open GitHub project:')"), 'GitHub open error');
  failOpen = false;
  // MultiCFG Agg: the online pull panel renders and a pull round-trips through IPC
  // without contacting a device (no host-key pin, or an unresolved inventory credential).
  await win.webContents.executeJavaScript("location.hash = '#/multicfg'");
  await waitFor(() => win.webContents.executeJavaScript("document.body.innerText.includes('Pull from live nodes')"), 'MultiCFG online pull panel');
  const pull = target => win.webContents.executeJavaScript(`window.snliDesktop.multicfg(crypto.randomUUID(), ${JSON.stringify({
    targets: [target], username: 'smoke', password: 'smoke', withDefaults: false, timeoutSeconds: 5,
  })})`);
  if (legacyProfile) {
    const { results } = await pull({ deviceId: 'legacy' });
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, false, 'an inventory device without credentials fails without connecting');
  } else if (process.platform !== 'win32') {
    assert.deepEqual(await pull({ target: '192.0.2.11' }), { results: [
      { target: '192.0.2.11', ok: false, error: 'No SSH host key is pinned for this node on port 22.' },
    ] }, 'pinned host keys are enforced before connecting');
  }
  await win.webContents.executeJavaScript('window.snliDesktop.multicfgCancel(crypto.randomUUID())');
  await win.webContents.executeJavaScript("location.hash = '#/direct'");
  await new Promise(resolve => setTimeout(resolve, 200));
  const removed = await win.webContents.executeJavaScript('document.body.innerText');
  assert.doesNotMatch(removed, /Send NETCONF call|Enable lab mode|Read Node|Send Create|Notification monitor/i);
  assert.equal(messageBoxes, 0, 'no native modal dialogs');
  let closed = false;
  win.once('closed', () => { closed = true; });
  app.once('will-quit', () => {
    assert.equal(closed, true, 'the main window closes before the app quits');
    assert.equal(BrowserWindow.getAllWindows().length, 0);
    clearTimeout(timer);
    console.log('Desktop renderer, restricted IPC, MultiCFG pull path, offline startup and cleanup/quit passed');
  });
  if (process.argv.includes('--test-renderer-crash')) win.webContents.forcefullyCrashRenderer();
  else win.close();
}).catch(error => {
  clearTimeout(timer);
  console.error(error);
  app.exit(1);
});
