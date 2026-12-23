import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  aggregateCsv, decodeCapture, defaultOutputName, endsWithBarePrompt, ipVersion, looksLikeCommandError, parseIpList, parseNode,
} from './multicfg.js';

// Expected CSVs come from the Python reference tool; see tests/fixtures/multicfg/generate.py.
const fixtures = JSON.parse(readFileSync(new URL('../../tests/fixtures/multicfg/cases.json', import.meta.url), 'utf8'));

for (const fixture of fixtures.cases) {
  test(`CSV is byte-identical to ${fixtures.tool}: ${fixture.name}`, () => {
    const nodes = fixture.files.map(file =>
      parseNode(decodeCapture(Buffer.from(file.base64, 'base64')), { source: file.name, preferIpv6: fixture.preferIpv6 }));
    assert.equal(aggregateCsv(nodes), fixture.csv);
  });
}

test('IP validation matches Python ipaddress.ip_address', () => {
  for (const [token, version] of fixtures.ips) assert.equal(ipVersion(token), version, JSON.stringify(token));
});

test('online label uses the target IP and hostname, and empty captures report an error', () => {
  const node = parseNode('system config hostname "PE-9"\n', { source: '192.0.2.9', targetIp: '192.0.2.9' });
  assert.equal(node.label, '192.0.2.9 (PE-9)');
  assert.equal(node.displayIp, '192.0.2.9');
  assert.deepEqual(parseNode('', { source: '.hidden' }).errors, ['No config lines could be extracted from .hidden']);
  assert.equal(parseNode('', { source: 'dir/node.v1.log' }).label, 'node.v1');
  assert.equal(defaultOutputName(2), 'MultiConfigAgg-2nodes.csv');
});

test('online command output helpers follow the Python collector', () => {
  const command = 'show running config excluding-bootstrap';
  assert.equal(looksLikeCommandError(`PE-1> ${command}\r\n      ^\r\nSHELL PARSER FAILURE: bad\r\nPE-1> `, command), true);
  assert.equal(looksLikeCommandError(`PE-1> ${command}\r\nPE-1> `, command), false);
  assert.equal(looksLikeCommandError(`PE-1> ${command}\r\nsystem config hostname "x"\r\nPE-1> `, command), false);
  assert.equal(endsWithBarePrompt('line\r\nPE-1.lab@x# \r\n'), true);
  assert.equal(endsWithBarePrompt('PE-1> show run'), false);
  assert.deepEqual(parseIpList('# lab\n192.0.2.1, 192.0.2.2\n\n 2001:db8::1 \n'), ['192.0.2.1', '192.0.2.2', '2001:db8::1']);
});
