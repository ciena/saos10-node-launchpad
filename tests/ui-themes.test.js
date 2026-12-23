import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBrowserChecks } from './helpers/browser.js';

const browser = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));

const harness = body => `<script>
  const paintSkin = document.documentElement.dataset.skin;
  const paintTheme = document.documentElement.dataset.theme;
  window.addEventListener('load', async () => {
    const result = document.createElement('pre');
    result.id = 'flow-result';
    try {
      const expect = (condition, message) => { if (!condition) throw new Error(message); };
      const tick = () => new Promise(resolve => setTimeout(resolve, 50));
      for (let attempt = 0; !document.querySelector('select[aria-label="Theme"]') && attempt < 60; attempt++) await tick();
      const root = document.documentElement;
      const picker = document.querySelector('select[aria-label="Theme"]');
      const choose = async value => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(picker, value);
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        await tick();
      };
      const modeButton = () => document.querySelector('.settings-dialog [aria-label^="Switch to"]');
      ${body}
      result.textContent = 'PASS';
    } catch (error) {
      result.textContent = 'FAIL: ' + (error instanceof Error ? error.stack : String(error));
    }
    if (window.parent !== window) { window.parent.postMessage({ snlThemeResult: result.textContent }, '*'); return; }
    result.dataset.done = 'true';
    document.body.append(result);
  });
</script>`;

const switching = harness(`
  expect(picker, 'Theme dropdown is missing from Settings');
  expect(picker.closest('.settings-dialog'), 'Theme dropdown is not in Settings');
  expect(!document.querySelector('header select[aria-label="Theme"]'), 'Theme dropdown is still in the header');
  document.querySelector('button[aria-label="Page settings"]').click();
  expect(picker.closest('dialog').open, 'Page settings did not open');
  expect([...picker.options].map(option => option.value + '=' + option.textContent).join('|')
    === 'modern=Modern (default)|retro=Retro|lotr=Lord of the Rings', 'Unexpected theme options');
  expect(picker.value === 'modern' && root.dataset.skin === 'modern', 'Modern is not the default theme');
  expect(!document.querySelector('.theme-banner'), 'Modern shows a themed banner');
  if (root.dataset.theme === 'dark') { modeButton().click(); await tick(); }
  modeButton().click(); await tick();
  expect(root.dataset.theme === 'dark' && localStorage.getItem('snl-theme') === 'dark',
    'Dark mode did not apply in Modern: ' + root.dataset.theme + '/' + localStorage.getItem('snl-theme'));

  for (const [skin, banner] of [['retro', 'SAOS Node Launchpad 2000'], ['lotr', 'The Great Ledger of SAOS']]) {
    await choose(skin);
    expect(root.dataset.skin === skin, skin + ' did not set data-skin');
    expect(root.dataset.theme === 'light', skin + ' did not force its light palette');
    expect(localStorage.getItem('snl-ui-theme') === JSON.stringify(skin), skin + ' was not persisted');
    expect(localStorage.getItem('snl-theme') === 'dark', skin + ' overwrote the stored dark preference');
    expect(document.querySelector('#view > .theme-banner')?.textContent.includes(banner), skin + ' banner is missing');
    expect(modeButton().disabled && document.querySelector('select[aria-label="Color scheme"]').disabled,
      skin + ' left Modern-only appearance controls enabled');
    expect(document.getElementById('skin-fixed-note')?.textContent.includes(picker.selectedOptions[0].textContent),
      skin + ' does not explain why light / dark mode is unavailable');
  }

  await choose('modern');
  expect(root.dataset.skin === 'modern' && root.dataset.theme === 'dark', 'Returning to Modern did not restore dark mode');
  expect(!document.querySelector('.theme-banner') && !modeButton().disabled, 'Modern did not restore its controls');
  await choose('lotr');

  // Reload in the same browser session; a restarted Chromium may not have flushed localStorage to disk yet.
  const persisted = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Persisted page did not report a result')), 20000);
    window.addEventListener('message', event => {
      if (typeof event.data?.snlThemeResult === 'string') { clearTimeout(timer); resolve(event.data.snlThemeResult); }
    });
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;inset:0;width:1440px;height:1000px;border:0';
    frame.src = 'persist.html';
    document.body.append(frame);
  });
  expect(persisted === 'PASS', 'persist: ' + persisted);
  document.querySelector('button[aria-label="Close settings"]').click();
  expect(!picker.closest('dialog').open, 'Page settings did not close');
`);

const persisted = harness(`
  expect(paintSkin === 'lotr' && paintTheme === 'light', 'Saved theme was not applied before first paint: ' + paintSkin + '/' + paintTheme);
  expect(picker.value === 'lotr' && root.dataset.skin === 'lotr', 'Saved theme was not restored in the dropdown');
  expect(document.querySelector('#view > .theme-banner'), 'Saved theme banner was not restored');
  expect(getComputedStyle(document.body).fontFamily.toLowerCase().includes('palatino'), 'Lord of the Rings typography is not applied');
`);

test('Theme dropdown switches skins, keeps light / dark preference and persists before paint', { skip: !browser }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snl-themes-'));
  try {
    const html = readFileSync(process.env.SNL_TEST_STANDALONE || new URL(`../release/saos10-node-launchpad-v${version}.html`, import.meta.url), 'utf8');
    const end = html.lastIndexOf('</body>');
    assert.ok(end >= 0);
    for (const [name, checks] of [['switch', switching], ['persist', persisted]]) writeFileSync(join(dir, `${name}.html`), html.slice(0, end) + checks + html.slice(end));
    const result = await runBrowserChecks(browser, {
      userDataDir: join(dir, 'profile'), width: 1440, url: pathToFileURL(join(dir, 'switch.html')).href, timeoutMs: 45000,
      flags: ['--allow-file-access-from-files'],
    });
    assert.equal(result, 'PASS', result);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
