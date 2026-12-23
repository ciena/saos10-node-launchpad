import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBrowserChecks } from './helpers/browser.js';

const browser = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);

// The Highspot tracker defines window.hsTrack; a stand-in records what the app reports to it.
test('Usage-tracking hooks: named sections, distinct labels, fixed choices only', { skip: !browser }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snl-tracking-'));
  try {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    const html = readFileSync(process.env.SNL_TEST_STANDALONE || new URL(`../release/saos10-node-launchpad-v${version}.html`, import.meta.url), 'utf8');
    const checks = `<script>
      const calls = [];
      window.hsTrack = (name, data) => calls.push(name + ': ' + data.label);
      const runtimeErrors = [];
      window.addEventListener('error', e => runtimeErrors.push(e.message));
      window.addEventListener('load', async () => {
        const result = document.createElement('pre');
        result.id = 'flow-result';
        document.body.append(result);
        const expect = (condition, message) => { if (!condition) throw new Error(message); };
        const tick = () => new Promise(resolve => setTimeout(resolve, 60));
        const waitFor = async selector => {
          for (let i = 0; i < 60; i++) { const node = document.querySelector(selector); if (node) return node; await tick(); }
          throw new Error('Missing ' + selector);
        };
        const navigate = async route => { location.hash = '#/' + route; await tick(); await waitFor('h1'); await tick(); };
        const choose = (select, value) => {
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
          select.dispatchEvent(new Event('change', { bubbles: true }));
        };
        try {
          await waitFor('.tool-cards');
          const cards = [...document.querySelectorAll('.tool-cards a')];
          expect(cards.length > 5 && cards.every(a => /^Card · \\S/.test(a.dataset.track || '')), 'Overview cards lack a data-track label');

          await navigate('golden');
          expect(document.querySelector('[data-track-section="build-your-golden-config"]'), 'Golden config panel is not a named section');
          const box = await waitFor('input[type=checkbox][aria-label^="Include "]');
          const title = box.getAttribute('aria-label').slice('Include '.length);
          box.click(); await tick();
          expect(calls.includes('golden: include ' + title), 'Golden selection not reported: ' + calls.join(' | '));

          await navigate('l3ip');
          const name = await waitFor('#name');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'TYPEDSECRET');
          name.dispatchEvent(new Event('input', { bubbles: true }));
          const platform = await waitFor('select#platform');
          const option = [...platform.options].find(o => o.value !== platform.value);
          choose(platform, option.value); await tick();
          expect(calls.includes('choose: platform = ' + (option.value || 'Automatic')), 'Select choice not reported: ' + calls.join(' | '));

          await navigate('validate');
          const release = await waitFor('select#review-release');
          const other = [...release.options].find(o => o.value !== release.value);
          choose(release, other.value); await tick();
          expect(calls.includes('choose: review-release = ' + other.value), 'Validator release not reported: ' + calls.join(' | '));

          await navigate('cheatsheet');
          await waitFor('section.cheatsheet-group');
          expect([...document.querySelectorAll('section.cheatsheet-group')].every(s => /^topic-/.test(s.dataset.trackSection || '')),
            'Cheatsheet topics are not named sections');

          expect(!calls.some(c => c.includes('TYPEDSECRET')), 'Typed text was reported');
          expect(runtimeErrors.length === 0, runtimeErrors.join('; '));
          result.textContent = 'PASS';
        } catch (error) { result.textContent = 'FAIL: ' + error.message; }
        result.dataset.done = 'true';
      });
    </script>`;
    const file = join(dir, 'app.html');
    const end = html.lastIndexOf('</body>');
    writeFileSync(file, html.slice(0, end) + checks + html.slice(end));
    const result = await runBrowserChecks(browser, {
      userDataDir: join(dir, 'profile'), width: 1440, url: pathToFileURL(file).href, timeoutMs: 60000,
      flags: ['--allow-file-access-from-files', '--enable-unsafe-swiftshader'],
    });
    assert.equal(result, 'PASS', result);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
