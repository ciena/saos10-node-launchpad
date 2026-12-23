import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron';
import { lstatSync, mkdirSync, statSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DesktopMultiCfgService } from './multicfg-read.ts';
import { HostKeys } from './host-keys.ts';
import { Inventory } from './inventory.ts';
import { z } from 'zod';
import { websiteUrls } from '../../src/websites.ts';

declare const __SNL_VERSION__: string;
const scheme = 'snl';
const origin = 'snl://app';
const renderer = join(__dirname, 'renderer');
app.setName('SNL Interactive');
// Keep the existing Chromium profile, inventory and host-key pins after renaming.
const userData = app.getPath('userData');
app.setName('Ciena SAOS Node Launchpad');
mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
let window: BrowserWindow | undefined;
let multiCfg: DesktopMultiCfgService | undefined;
let hostKeys: HostKeys | undefined;
let inventory: Inventory | undefined;
let closingRequested = false;
const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://dgwl7tykn828q.cloudfront.net",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function isAppUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'snl:' && url.hostname === 'app' && !url.port &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

function isRendererUrl(value: string) {
  if (!isAppUrl(value)) return false;
  const path = new URL(value).pathname;
  return path === '/' || path === '/index.html';
}

async function serve(request: Request) {
  if (!isAppUrl(request.url) || request.method !== 'GET') return new Response('Forbidden', { status: 403 });
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(request.url).pathname); }
  catch { return new Response('Invalid path', { status: 400 }); }
  if (pathname.includes('\0') || pathname.includes('\\')) return new Response('Invalid path', { status: 400 });
  const file = resolve(renderer, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(renderer + sep)) return new Response('Forbidden', { status: 403 });
  try {
    if (!statSync(file).isFile()) return new Response('Not found', { status: 404 });
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const response = await net.fetch(pathToFileURL(file).href);
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (extname(file) === '.html') headers.set('Content-Security-Policy', csp);
  return new Response(response.body, { status: response.status, headers });
}

function createWindow() {
  const configDir = app.getPath('userData');
  const exists = (file: string) => {
    try { lstatSync(file); return true; }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const pinsPath = join(configDir, 'host-keys.json');
  const inventoryPath = join(configDir, 'inventory.json');
  hostKeys = exists(pinsPath) ? HostKeys.load(pinsPath) : undefined;
  inventory = exists(inventoryPath) ? Inventory.load(inventoryPath) : new Inventory();
  closingRequested = false;
  multiCfg = new DesktopMultiCfgService({ hostKeys, inventory });
  const current = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: 'Ciena SAOS Node Launchpad',
    icon: join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  window = current;
  current.webContents.on('will-navigate', (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  current.webContents.on('will-redirect', (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  current.webContents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = params.isEditable
      ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]
      : params.selectionText ? [{ role: 'copy' }, { role: 'selectAll' }] : [{ role: 'selectAll' }];
    Menu.buildFromTemplate(template).popup({ window: current });
  });
  current.webContents.on('render-process-gone', (_event, details) => {
    console.error('SNL desktop renderer stopped:', details.reason);
    current.close();
  });
  current.on('close', () => {
    closingRequested = true;
    multiCfg?.shutdown();
  });
  current.on('closed', () => {
    if (window === current) { window = undefined; multiCfg = undefined; inventory = undefined; hostKeys = undefined; }
  });
  void current.loadURL(`${origin}/`);
}

app.whenReady().then(async () => {
  protocol.handle(scheme, serve);
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        !isRendererUrl(event.senderFrame.url) || !multiCfg || !inventory) throw new Error('Desktop request rejected');
    return { multiCfg, inventory };
  };
  ipcMain.handle('snli:version', event => {
    trusted(event);
    return app.getVersion();
  });
  let savingStandalone = false;
  ipcMain.handle('snli:save-standalone', async event => {
    trusted(event);
    if (closingRequested || !window) throw new Error('Desktop service unavailable');
    if (savingStandalone) throw new Error('A standalone save dialog is already open');
    savingStandalone = true;
    try {
      const choice = await dialog.showSaveDialog(window, {
        title: 'Save standalone HTML', defaultPath: `saos10-node-launchpad-v${__SNL_VERSION__}.html`,
        filters: [{ name: 'HTML', extensions: ['html'] }],
      });
      if (choice.canceled) return { saved: false };
      if (!choice.filePath) throw new Error('Save dialog returned no destination');
      if (closingRequested) throw new Error('Desktop service unavailable');
      await copyFile(join(__dirname, 'standalone.html'), choice.filePath);
      return { saved: true };
    } finally {
      savingStandalone = false;
    }
  });
  ipcMain.handle('snli:open-project', async event => {
    trusted(event);
    if (closingRequested) throw new Error('Desktop service unavailable');
    await shell.openExternal('https://github.com/ciena/saos10-node-launchpad');
  });
  ipcMain.handle('snli:open-website', async (event, url: unknown) => {
    trusted(event);
    if (closingRequested) throw new Error('Desktop service unavailable');
    if (typeof url !== 'string' || !websiteUrls.has(url)) throw new Error('Website not allowed');
    await shell.openExternal(url);
  });
  ipcMain.handle('snli:devices', (event, input: unknown) => {
    const { inventory: current } = trusted(event);
    z.strictObject({}).parse(input);
    return current.list();
  });
  ipcMain.handle('snli:multicfg', async (event, id: unknown, input: unknown) => {
    const { multiCfg: service } = trusted(event);
    try { return await service.collect(id, input); }
    catch (error) {
      if (error instanceof z.ZodError) throw new Error('Provide valid node IP addresses, a username and password, and a timeout of 5-600 seconds');
      const message = error instanceof Error ? error.message : '';
      if (['Desktop service unavailable', 'A configuration pull is already in progress', 'Configuration pull cancelled',
        'Invalid or oversized request'].includes(message)) throw new Error(message);
      throw new Error('Configuration pull failed.');
    }
  });
  ipcMain.handle('snli:multicfg-cancel', (event, id: unknown) => {
    trusted(event);
    multiCfg?.cancel(id);
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch(error => {
  console.error('SNL desktop startup failed:', error);
  dialog.showErrorBox('Ciena SAOS Node Launchpad startup failed', 'Check the desktop inventory and host-key configuration files.');
  app.exit(1);
});

app.on('window-all-closed', () => {
  app.quit();
});
