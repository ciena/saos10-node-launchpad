import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { configText, generate } from '../src/generator/l2evc.js';
import { BrowserCleanupError, runBrowserChecks } from './helpers/browser.js';

const browser = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const enabled = browser && process.env.SNL_TEST_STANDALONE && process.env.SNL_TEST_TRANSLATOR_PYTHON
  && process.env.SNL_TEST_TRANSLATOR_REPO;

test('standalone preview uses local MCP over browser CORS and rejects a denied origin',
  { skip: !enabled, timeout: 150000 }, async () => {
    const script = `
import json
import socket
import uvicorn
from starlette.middleware.cors import CORSMiddleware
from mcp_server import create_server

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
sock.listen(128)
print(sock.getsockname()[1], flush=True)
base = create_server().http_app(path="/mcp", stateless_http=False, json_response=False)
allowed = CORSMiddleware(base, allow_origins=["null"], allow_methods=["POST", "DELETE"],
    allow_headers=["content-type", "mcp-protocol-version", "mcp-session-id"],
    expose_headers=["mcp-session-id"])
denied = CORSMiddleware(base, allow_origins=[], allow_methods=["POST", "DELETE"],
    allow_headers=["content-type", "mcp-protocol-version", "mcp-session-id"])
async def app(scope, receive, send):
    if scope["type"] == "http":
        headers = dict(scope["headers"])
        print(json.dumps({"method": scope["method"], "query": scope["query_string"].decode(),
            "origin": headers.get(b"origin", b"").decode(),
            "request_method": headers.get(b"access-control-request-method", b"").decode(),
            "request_headers": headers.get(b"access-control-request-headers", b"").decode(),
            "private_network": headers.get(b"access-control-request-private-network", b"").decode()}), flush=True)
    target = denied if scope["type"] == "http" and scope["query_string"] == b"denied" else allowed
    await target(scope, receive, send)
uvicorn.Server(uvicorn.Config(app, log_level="error")).run(sockets=[sock])
`;
    const child = spawn(process.env.SNL_TEST_TRANSLATOR_PYTHON, ['-c', script], {
      cwd: process.env.SNL_TEST_TRANSLATOR_REPO, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-8000); });
    const exited = new Promise(resolve => {
      child.once('error', error => resolve({ error: error.message }));
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    const dir = mkdtempSync(join(tmpdir(), 'snl-browser-translator-'));
    let retainDir = false;
    try {
      const port = await Promise.race([
        new Promise(resolve => child.stdout.once('data', data => resolve(Number(String(data).split('\n')[0])))),
        exited.then(result => { throw new Error(`Local translator exited: ${JSON.stringify(result)} ${stderr}`); }),
        delay(15000, undefined, { ref: false }).then(() => { throw new Error(`Local translator startup timed out: ${stderr}`); }),
      ]);
      assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
      const url = `http://127.0.0.1:${port}/mcp`;
      let ready = false;
      for (let i = 0; i < 100; i++) {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
          if ([400, 405, 406].includes(response.status)) { ready = true; break; }
          throw new Error(`Unexpected readiness response: HTTP ${response.status}`);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Local translator exited: ${stderr}`);
          await delay(50);
        }
      }
      assert.ok(ready, `Local translator was not ready: ${stderr}`);
      const html = readFileSync(process.env.SNL_TEST_STANDALONE, 'utf8');
      const cli = configText(generate({ left: { role: 'ENNI' }, cfm: { enabled: false } }));
      const checks = `<script>
        window.addEventListener('load', async () => {
          const result = document.createElement('pre');
          result.id = 'flow-result'; result.textContent = 'RUNNING'; document.body.append(result);
          const expect = (value, message) => { if (!value) throw new Error(message); };
          const wait = async (condition, message) => {
            for (let i = 0; i < 800; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
            throw new Error(message);
          };
          const nativeFetch = window.fetch.bind(window);
          let deny = false;
          const calls = [];
          window.fetch = async (target, options) => {
            expect(String(target) === 'https://dgwl7tykn828q.cloudfront.net/mcp', 'Unexpected translator target');
            const response = await nativeFetch(${JSON.stringify(url)} + (deny ? '?denied' : ''), options);
            calls.push({ method: options.method, sentSession: options.headers['mcp-session-id'],
              receivedSession: response.headers.get('mcp-session-id'), status: response.status });
            return response;
          };
          try {
            location.hash = '#/validate';
            await wait(() => document.querySelector('#review-cli'), 'Validator did not open');
            const area = document.querySelector('#review-cli');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(cli)});
            area.dispatchEvent(new Event('input', { bubbles: true }));
            const platform = document.querySelector('#review-platform');
            platform.value = 'cn3984'; platform.dispatchEvent(new Event('change', { bubbles: true }));
            const button = () => [...document.querySelectorAll('button')].find(item => item.textContent.includes('Preview NETCONF XML'));
            await wait(() => button() && !button().disabled, 'Preview action is not ready');
            button().click();
            await wait(() => document.querySelector('[aria-label="Experimental XML preview"]')
              || document.querySelector('[role="alert"]'), 'Real HTTP preview did not finish');
            expect(document.querySelector('[aria-label="Experimental XML preview"]'),
              'Real HTTP preview failed: ' + document.querySelector('[role="alert"]')?.textContent
              + '; calls=' + JSON.stringify(calls));
            const xml = document.querySelector('[aria-label="Experimental XML preview"]').textContent;
            expect(/<pop-type\\s*\\/>/.test(xml) && !xml.includes('<pop-type>None</pop-type>'),
              'Converted XML contains an invalid empty leaf');
            expect(document.querySelector('#view').textContent.includes('Preview only: do not apply'),
              'Preview safety warning is missing');
            expect(calls.length === 5 && calls.map(call => call.method).join('|') === 'POST|POST|POST|POST|DELETE',
              'Unexpected HTTP lifecycle: ' + JSON.stringify(calls));
            const session = calls[0].receivedSession;
            expect(session && calls.slice(1).every(call => call.sentSession === session)
              && calls.at(-1).status >= 200 && calls.at(-1).status < 300,
              'Session ID or explicit termination failed: ' + JSON.stringify(calls));
            deny = true;
            button().click();
            await wait(() => document.querySelector('[role="alert"]')?.textContent.includes('CORS origin "null"'),
              'Denied origin was not reported');
            expect(!document.querySelector('[aria-label="Experimental XML preview"]') && calls.length === 5,
              'Denied request returned stale output or crossed CORS');
            result.textContent = 'PASS'; result.dataset.done = 'true';
          } catch (error) { result.textContent = 'FAIL: ' + (error.stack || error.message); result.dataset.done = 'true'; }
        });
      </script>`;
      const end = html.lastIndexOf('</body>');
      assert.ok(end >= 0);
      const file = join(dir, 'app.html');
      writeFileSync(file, html.slice(0, end) + checks + html.slice(end));
      const browserResult = await runBrowserChecks(browser, {
        userDataDir: join(dir, 'profile'), width: 1440, url: pathToFileURL(file).href, timeoutMs: 100000,
        flags: ['--enable-unsafe-swiftshader'],
      });
      assert.equal(browserResult, 'PASS', `${browserResult}\nLocal server requests: ${stdout}\nServer errors: ${stderr}`);
      const requests = stdout.trim().split('\n').slice(1).map(line => JSON.parse(line));
      assert.ok(requests.some(item => item.method === 'OPTIONS' && !item.query && item.origin === 'null'
        && item.request_method === 'POST' && item.request_headers.includes('mcp-protocol-version')),
      'No allowed POST CORS preflight with the expected origin and headers');
      assert.ok(requests.some(item => item.method === 'OPTIONS' && !item.query && item.origin === 'null'
        && item.request_method === 'DELETE' && item.request_headers.includes('mcp-session-id')),
      'No allowed DELETE CORS preflight with the session header');
      assert.ok(requests.some(item => item.method === 'DELETE' && !item.query && item.origin === 'null'), 'No real session DELETE');
      assert.ok(requests.some(item => item.method === 'OPTIONS' && item.query === 'denied'
        && item.origin === 'null' && item.request_method === 'POST'), 'No denied CORS preflight');
      assert.ok(!requests.some(item => item.method === 'POST' && item.query === 'denied'), 'Denied CORS sent a POST');
    } catch (error) {
      if (error instanceof BrowserCleanupError) retainDir = true;
      throw error;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      let result = await Promise.race([exited, delay(5000, undefined, { ref: false }).then(() => null)]);
      if (!result) {
        child.kill('SIGKILL');
        result = await Promise.race([exited, delay(5000, undefined, { ref: false }).then(() => null)]);
      }
      if (!retainDir) rmSync(dir, { recursive: true, force: true });
      assert.ok(result, `Could not stop local translator process ${child.pid}`);
    }
  });
