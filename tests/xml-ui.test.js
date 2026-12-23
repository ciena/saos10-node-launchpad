import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBrowserChecks } from './helpers/browser.js';

const browser = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);

test('offline builders default to CLI and show labeled, copyable XML and legacy output', { skip: !browser }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'snl-xml-ui-'));
  try {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    const html = readFileSync(process.env.SNL_TEST_STANDALONE || new URL(`../release/saos10-node-launchpad-v${version}.html`, import.meta.url), 'utf8');
    const checks = `<script>
      window.addEventListener('load', async () => {
        const result = document.createElement('pre'); result.id = 'flow-result';
        const tick = () => new Promise(resolve => setTimeout(resolve, 70));
        const expect = (condition, message) => { if (!condition) throw new Error(message); };
        const radio = label => [...document.querySelectorAll('.output-panel label')].find(el => el.textContent.trim() === label)?.querySelector('input');
        const navigate = async route => {
          location.hash = '#/' + route;
          for (let i = 0; i < 80; i++) { await tick(); if (radio('CLI')) return; }
          throw new Error('Missing format controls on ' + route);
        };
        try {
          let copied = '';
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copied = text; } } });
          document.execCommand = action => {
            if (action !== 'copy') return false;
            copied = document.querySelector('textarea[style*="position"]').value;
            return true;
          };
          for (const route of ['l2evc', 'l3ip', 'sat']) {
            await navigate(route);
            expect(radio('CLI').checked, route + ': CLI is not the default');
            radio('XML').click(); await tick();
            expect(radio('XML').checked && !document.querySelector('.output-panel').textContent.includes('XML output is incomplete'), route + ': obsolete XML warning');
            const copy = document.querySelector('.tab-body .code-block .code-heading button');
            copy.click(); await tick();
            expect(copied && !copied.includes('<!-- INCOMPLETE: tested only'), route + ': copy contains a tested RPC warning');
            let blob;
            const createUrl = URL.createObjectURL, anchorClick = HTMLAnchorElement.prototype.click;
            URL.createObjectURL = value => { blob = value; return createUrl.call(URL, value); };
            HTMLAnchorElement.prototype.click = function () { if (!this.download) anchorClick.call(this); };
            try { [...document.querySelectorAll('.output-panel button')].find(button => button.textContent.includes('Download .txt')).click(); }
            finally { URL.createObjectURL = createUrl; HTMLAnchorElement.prototype.click = anchorClick; }
            expect(blob && !(await blob.text()).includes('<!-- INCOMPLETE: tested only'), route + ': download contains a tested RPC warning');
            radio('CLI').click(); await tick();
            expect(!document.querySelector('.tab-body').textContent.includes('NETCONF equivalent not verified'), route + ': CLI did not return');
          }
          radio('XML').click(); await tick();
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Run & verify').click();
          await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<test-instance-statistics>'),
            'reflector XML statistics read missing');
          [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Show Advanced').click();
          await tick();
          document.getElementById('sat-test-outage').click(); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('Stop Outage manually before collecting statistics')
            && document.querySelector('.tab-body').textContent.includes('<test-instance-stop '),
            'outage stop XML action missing');
          document.getElementById('sat-test-outage').click(); await tick();
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Config').click();
          radio('CLI').click(); await tick();
          const platform = document.getElementById('reflectorPlatform');
          platform.value = 'SAOS8'; platform.dispatchEvent(new Event('change', { bubbles: true })); await tick();
          radio('XML').click(); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('Reflector - SAOS8 CLI'), 'legacy endpoint not labeled');
          expect(document.querySelector('.tab-body').textContent.includes('benchmark create reflector'), 'legacy CLI is missing');
          await navigate('l2evc');
          const role = document.getElementById('l2-right-role');
          role.value = 'ENNI'; role.dispatchEvent(new Event('change', { bubbles: true })); await tick();
          const vlan = document.getElementById('l2-right-vlan');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(vlan, '200');
          vlan.dispatchEvent(new Event('input', { bubbles: true })); await tick();
          radio('XML').click(); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<fds '),
            'offline EVC XML draft is missing');
          const xml = [...document.querySelectorAll('.tab-body .code-block')][0].querySelectorAll('code');
          const payload = [...xml].map(line => line.textContent).join('\\n');
          expect(!new DOMParser().parseFromString(payload, 'application/xml').querySelector('parsererror'),
            'EVC RPC is not well-formed XML');
          const evcBlocks = [...document.querySelectorAll('.tab-body .code-block')];
          const classifierBlock = evcBlocks.find(block => block.textContent.includes('<classifiers '));
          const serviceBlock = evcBlocks.find(block => block.textContent.includes('<fds '));
          expect(classifierBlock && serviceBlock && classifierBlock !== serviceBlock,
            'shared classifier and service must be separately copyable');
          const rpcBlocks = evcBlocks.filter(block => block.textContent.includes('<rpc '));
          rpcBlocks.forEach((block, index) => expect(block.querySelector('.code-heading span').textContent.includes('operation ' + (index + 1) + ' of ' + rpcBlocks.length),
            'EVC operation count is incorrect'));
          expect(!document.querySelector('.tab-body').textContent.includes('INCOMPLETE'), 'tested EVC operations show an incomplete warning');
          classifierBlock.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<classifier ') && !copied.includes('<fds ') && !copied.includes('INCOMPLETE'), 'classifier copy lost its separation');
          serviceBlock.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<fds ') && !copied.includes('<classifiers ') && !copied.includes('INCOMPLETE'), 'service copy lost its separation');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied service RPC is not well-formed XML');
          let evcBlob;
          const evcCreateUrl = URL.createObjectURL, evcAnchorClick = HTMLAnchorElement.prototype.click;
          URL.createObjectURL = value => { evcBlob = value; return evcCreateUrl.call(URL, value); };
          HTMLAnchorElement.prototype.click = function () { if (!this.download) evcAnchorClick.call(this); };
          try { [...document.querySelectorAll('.output-panel button')].find(button => button.textContent.includes('Download .txt')).click(); }
          finally { URL.createObjectURL = evcCreateUrl; HTMLAnchorElement.prototype.click = evcAnchorClick; }
          const evcDownload = await evcBlob.text();
          expect(evcDownload.includes('<classifiers ') && evcDownload.includes('<fds ')
            && evcDownload.includes('delay-measurement-config') && evcDownload.includes('<fdbs-state')
            && !evcDownload.includes('Shared classifier'), 'EVC bundle lost separated RPCs or retained warnings');
          const soamBlock = evcBlocks.find(block => block.textContent.includes('delay-measurement-config'));
          expect(soamBlock,
            'default SOAM RPC is missing');
          soamBlock.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('delay-measurement-config') && copied.includes('loss-measurement-config')
            && !copied.includes('INCOMPLETE'), 'SOAM copy lost measurements');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied SOAM RPC is not well-formed XML');
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'One-time setup').click();
          await tick();
          const prerequisiteBlocks = [...document.querySelectorAll('.tab-body .code-block')];
          const sampleMeter = prerequisiteBlocks.find(block => block.textContent.includes('<name>BP_PROFILE_1</name>'));
          const sampleClassifier = prerequisiteBlocks.find(block => block.textContent.includes('<name>CLASSIFIER_4096</name>'));
          const domain = prerequisiteBlocks.find(block => block.textContent.includes('<id>md3</id>'));
          expect(sampleMeter && sampleClassifier && domain, 'one-time prerequisite XML edits are missing');
          const globalSection = domain.closest('section');
          const globalBlocks = [...globalSection.querySelectorAll('.code-block')];
          const globalEnable = globalBlocks.find(block => block.textContent.includes('<cfm-global-config '));
          expect(globalEnable && globalBlocks.length === 9 && !globalSection.textContent.includes('NETCONF equivalent not verified'),
            'global CFM enable XML is missing');
          globalBlocks.forEach((block, index) => expect(block.querySelector('.code-heading span').textContent.includes('operation ' + (index + 1) + ' of 9'),
            'global CFM operation count is incorrect'));
          globalEnable.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<test-option>test-then-set</test-option>') && copied.includes('<admin-state>enable</admin-state>'),
            'global CFM copy is missing its payload');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied global CFM RPC is not well-formed XML');
          globalSection.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<cfm-global-config ') && copied.includes('<maintenance-domain')
            && !copied.includes('NETCONF equivalent not verified'), 'global section copy is inconsistent');
          domain.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<maintenance-domain') && !copied.includes('INCOMPLETE'),
            'maintenance-domain copy lost its payload');
          sampleMeter.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<meter-profile>') && !copied.includes('INCOMPLETE'), 'one-time prerequisite copy lost its payload');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied prerequisite RPC is not well-formed XML');
          expect(evcDownload.includes('<name>BP_PROFILE_1</name>') && evcDownload.includes('<name>CLASSIFIER_4096</name>')
            && evcDownload.includes('<cfm-global-config ') && !evcDownload.includes('shared prerequisite merge')
            && !evcDownload.includes('modify an existing shared domain'),
            'EVC bundle lost prerequisites or retained warnings');
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Verify').click();
          await tick();
          expect(document.querySelector('.tab-body').textContent.includes('delay-measurement-current-stats'),
            'EVC CFM operational XML reads are missing');
          const fdbBlock = [...document.querySelectorAll('.tab-body .code-block')].find(block => block.textContent.includes('<fdbs-state'));
          expect(fdbBlock && !fdbBlock.textContent.includes('VERIFIED SHAPE'),
            'verified named FDB XML read is missing');
          fdbBlock.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('<fdbs-state') && copied.includes('<name>evpl-Tony1-v1337</name>'),
            'copied FDB GET lost its filter');
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Remove').click();
          await tick();
          const removal = [...document.querySelectorAll('.tab-body .code-block')];
          expect(removal.length === 6, 'expected six ordered removal RPCs');
          expect(removal.slice(4).every(block => block.textContent.includes('<classifiers')),
            'classifier deletes are not last in the removal order');
          removal[0].querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('nc:operation="delete"') && !copied.includes('INCOMPLETE'),
            'individual removal copy lost its payload');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied removal RPC is not well-formed XML');
          expect(!document.querySelector('.tab-body .command-line-copy'), 'XML has per-line copy controls');
          document.querySelector('[aria-label="Detail level"] [data-mode="advanced"]').click(); await tick();
          const cos = document.getElementById('l2-left-fixedCos');
          cos.value = '7'; cos.dispatchEvent(new Event('change', { bubbles: true })); await tick();
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Config').click();
          await tick();
          const cosBlock = [...document.querySelectorAll('.tab-body .code-block')].find(block => block.textContent.includes('<non-conforming-cos>56</non-conforming-cos>'));
          expect(cosBlock, 'fixed_56 XML operation is missing');
          cosBlock.querySelector('.code-heading button').click(); await tick();
          expect(!copied.includes('shared map') && copied.includes('<name>fixed_56</name>'), 'fixed CoS copy lost its payload');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'), 'copied fixed CoS RPC is not well-formed XML');
          await navigate('l3ip');
          const prefix = document.getElementById('prefix');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(prefix, '32');
          prefix.dispatchEvent(new Event('input', { bubbles: true })); await tick();
          radio('XML').click(); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<type xmlns="http://ciena.com/ns/yang/ciena-openconfig-interfaces">loopback</type>'),
            'tested IPv4 loopback XML is missing');
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Verify').click();
          await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<interfaces xmlns="http://openconfig.net/yang/interfaces">')
            && document.querySelector('.tab-body').textContent.includes('<rib-state'),
            'IP summary and routing XML reads are missing');
          const ipVerify = document.querySelector('.tab-body section');
          const ipBlocks = [...ipVerify.querySelectorAll('.code-block')];
          const ipRpcs = ipBlocks.filter(block => block.textContent.includes('<rpc '));
          expect(ipBlocks.some(block => block.textContent.includes('NETCONF equivalent not verified')
            && block.textContent.includes('show run config | grep')), 'IP grep placeholder is missing');
          ipRpcs.forEach((block, index) => expect(block.querySelector('.code-heading span').textContent.includes('operation ' + (index + 1) + ' of ' + ipRpcs.length),
            'placeholder was counted as an RPC'));
          ipVerify.querySelector('.code-heading button').click(); await tick();
          expect(copied.includes('NETCONF equivalent not verified') && copied.includes('<interfaces '),
            'mixed IP section copy lost a placeholder or RPC');
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Remove').click();
          await tick();
          document.querySelector('.tab-body .code-block .code-heading button').click(); await tick();
          expect(copied.includes('nc:operation="delete"') && !copied.includes('INCOMPLETE'),
            'loopback removal copy is missing its payload');
          expect(!new DOMParser().parseFromString(copied, 'application/xml').querySelector('parsererror'),
            'copied loopback removal is not well-formed XML');
          const ipPlatform = document.getElementById('platform');
          ipPlatform.value = 'SAOS10 (392x)'; ipPlatform.dispatchEvent(new Event('change', { bubbles: true })); await tick();
          [...document.querySelectorAll('.output-panel [role="tab"]')].find(tab => tab.textContent === 'Config').click(); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<prefix-length>32</prefix-length>'),
            '392x IPv4 loopback XML is missing');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(prefix, '30');
          prefix.dispatchEvent(new Event('input', { bubbles: true })); await tick();
          document.querySelector('[aria-label="Detail level"] [data-mode="advanced"]').click(); await tick();
          const mtu = document.getElementById('mtu');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(mtu, '1500');
          mtu.dispatchEvent(new Event('input', { bubbles: true })); await tick();
          expect(document.querySelector('.tab-body').textContent.includes('<initiate-l2-transform>')
            && document.querySelector('.tab-body').textContent.includes('<prefix-length>30</prefix-length>'),
            '392x routed sample XML is missing');
          result.textContent = 'PASS';
        } catch (error) { result.textContent = 'FAIL: ' + (error.stack || String(error)); }
        result.dataset.done = 'true'; document.body.append(result);
      });
    </script>`;
    const file = join(dir, 'xml.html');
    const end = html.lastIndexOf('</body>');
    writeFileSync(file, html.slice(0, end) + checks + html.slice(end));
    const result = await runBrowserChecks(browser, {
      userDataDir: join(dir, 'profile'), width: 1440, url: `${pathToFileURL(file).href}#/l2evc`, timeoutMs: 30000,
    });
    assert.equal(result, 'PASS', result);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
