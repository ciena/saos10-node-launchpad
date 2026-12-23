import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBrowserChecks } from './helpers/browser.js';

const browser = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));

const checks = `<script>
window.addEventListener('load', async () => {
  const result = document.createElement('pre');
  result.id = 'flow-result';
  const expect = (condition, message) => { if (!condition) throw new Error(message); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 70));
  try {
    for (let i = 0; i < 80 && !document.querySelector('.sidebar-scroll nav'); i++) await tick();
    const shell = document.querySelector('.app-shell');
    const sidebar = document.querySelector('.app-navigation');
    const scroll = document.querySelector('.sidebar-scroll');
    const toggle = () => document.querySelector('.sidebar-toggle');
    const handle = () => document.querySelector('.sidebar-resize');
    const link = () => document.querySelector('.app-navigation a[href="#/websites"]');
    const width = () => Math.round(sidebar.getBoundingClientRect().width);
    if (location.hash === '#persist') {
      expect(shell.classList.contains('sidebar-collapsed'), 'Collapsed state was not restored');
      toggle().click(); await tick();
      expect(width() === 360, 'Expanded width was not restored: ' + width());
    } else if (innerWidth <= 700) {
      expect(getComputedStyle(sidebar).display === 'none', 'Mobile navigation should start closed');
      document.querySelector('.mobile-menu').click(); await tick();
      expect(getComputedStyle(sidebar).display !== 'none' && link().getBoundingClientRect().width > 100, 'Mobile navigation did not open with labels');
      expect(getComputedStyle(link().querySelector('span')).position !== 'absolute', 'Mobile navigation label remains visually hidden');
      link().click(); await tick();
      expect(getComputedStyle(sidebar).display === 'none', 'Mobile navigation did not close after navigation');
    } else {
      expect(width() === (innerWidth <= 1000 ? 190 : 228), 'Unexpected default sidebar width');
      sidebar.style.height = '300px';
      expect(scroll.scrollHeight > scroll.clientHeight, 'Navigation is not independently scrollable');
      const pageY = window.scrollY;
      scroll.scrollTop = scroll.scrollHeight; await tick();
      expect(scroll.scrollTop > 0 && window.scrollY === pageY, 'Sidebar scrolling moved the page');
      scroll.scrollTop = 0;
      sidebar.style.height = '';
      handle().focus();
      handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); await tick();
      expect(width() === 360 && handle().getAttribute('aria-valuenow') === '360', 'Keyboard resize failed');
      handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); await tick();
      expect(width() === 176, 'Keyboard minimum failed');
      handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await tick();
      expect(width() === 186, 'Keyboard arrow resize failed');
      // Synthetic pointer events exercise drag behavior; capture itself requires a real pointer.
      handle().setPointerCapture = () => {};
      handle().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: 186 }));
      handle().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 500 }));
      handle().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: 500 })); await tick();
      expect(width() === 360 && JSON.parse(localStorage.getItem('snl-sidebar-width')) === 360, 'Pointer resize or maximum failed');
      toggle().click(); await tick();
      expect(width() === 64 && toggle().getAttribute('aria-label') === 'Expand sidebar', 'Collapse failed');
      expect(link().textContent.trim() === 'Websites' && link().title === 'Websites', 'Collapsed link lost its accessible name');
      link().click(); await tick();
      expect(location.hash === '#/websites' && link().getAttribute('aria-current') === 'page', 'Collapsed navigation failed');
      const checkFrame = (hash, frameWidth) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Sidebar frame timed out')), 15000);
        const frame = document.createElement('iframe');
        const receive = event => {
          if (event.source === frame.contentWindow && typeof event.data?.sidebarResult === 'string') {
            clearTimeout(timer); window.removeEventListener('message', receive); frame.remove(); resolve(event.data.sidebarResult);
          }
        };
        window.addEventListener('message', receive);
        frame.style.cssText = 'position:fixed;inset:0;width:' + frameWidth + 'px;height:900px;border:0';
        frame.src = 'sidebar.html#' + hash;
        document.body.append(frame);
      });
      expect(await checkFrame('mobile', 390) === 'PASS', 'Collapsed desktop preference broke mobile navigation');
      const saved = await checkFrame('persist', 1440);
      expect(saved === 'PASS', 'Persistence: ' + saved);
      toggle().click(); await tick();
      expect(width() === 360, 'Expanded width was not retained');
    }
    result.textContent = 'PASS';
  } catch (error) {
    result.textContent = 'FAIL: ' + (error instanceof Error ? error.stack : String(error));
  }
  if (window.parent !== window) { window.parent.postMessage({ sidebarResult: result.textContent }, '*'); return; }
  result.dataset.done = 'true';
  document.body.append(result);
});
</script>`;

for (const width of [390, 768, 1440]) {
  test(`Resizable sidebar at ${width}px`, { skip: !browser }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'snl-sidebar-'));
    try {
      const html = readFileSync(process.env.SNL_TEST_STANDALONE || new URL(`../release/saos10-node-launchpad-v${version}.html`, import.meta.url), 'utf8');
      const end = html.lastIndexOf('</body>');
      assert.ok(end >= 0);
      writeFileSync(join(dir, 'sidebar.html'), html.slice(0, end) + checks + html.slice(end));
      const result = await runBrowserChecks(browser, {
        userDataDir: join(dir, 'profile'), width, url: pathToFileURL(join(dir, 'sidebar.html')).href,
        timeoutMs: 45000, flags: ['--allow-file-access-from-files'],
      });
      assert.equal(result, 'PASS', result);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
