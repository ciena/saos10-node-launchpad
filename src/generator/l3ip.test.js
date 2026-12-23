import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generate, PLATFORMS } from './l3ip.js';

const CELLS = new Map(JSON.parse(readFileSync(new URL('../../reference/xlsx-export/L3-IP-Ints.cells.json', import.meta.url)))
  .map(cell => [cell.cell, cell.value]));
const rows = (prefix, start, end) => Array.from({ length: end - start + 1 }, (_, i) => CELLS.get(`${prefix}${start + i}`)).filter(v => v !== null && v !== undefined && v !== '');

test('SAOS10 defaults match the workbook config and verification cells', () => {
  const out = generate();
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.config, rows('P', 16, 24).filter(line => !line.startsWith('#')));
  assert.deepEqual(out.show, rows('P', 26, 32));
});

test('SAOS10 Management role is explicit and Data preserves the default', () => {
  for (const platform of PLATFORMS.slice(0, 2)) {
    for (const networkType of ['broadcast', 'point-to-point']) {
      const out = generate({ platform, networkType, role: 'Management', name: 'DummyIP1', mtu: '1500' });
      assert.deepEqual(out.errors, []);
      assert.ok(out.config.includes(`oc-if:interfaces interface int_DummyIP1 config name int_DummyIP1 admin-status true role management${networkType === 'point-to-point' ? ' type point-to-point' : ''} underlay-binding config fd fd_DummyIP1`));
    }
  }
  assert.ok(!generate().config.some(line => line.includes('role management')));
  assert.ok(generate({ role: 'invalid' }).errors.length);
  for (const platform of PLATFORMS.slice(2)) {
    const out = generate({ platform, role: 'Management' });
    assert.ok(out.errors.some(error => error.includes('only for SAOS10')));
    assert.deepEqual(out.config, []);
  }
});

test('IP configs have no comment placeholders on any platform', () => {
  for (const platform of PLATFORMS) {
    for (const vlan of ['0', '1000']) {
      assert.ok(generate({ platform, vlan }).config.every(line => !line.startsWith('#')));
    }
  }
});

test('SAOS6 and SAOS8 produce their platform-specific interface setup', () => {
  const saos6 = generate({ platform: 'SAOS6' });
  assert.deepEqual(saos6.config, rows('N', 15, 24));
  assert.deepEqual(saos6.show, rows('N', 26, 32));
  assert.ok(saos6.config[0].startsWith('vlan create vlan'));
  assert.ok(saos6.config.some(line => line.includes('interface create ip-interface ip1')));
  const saos8 = generate({ platform: PLATFORMS[2] });
  assert.deepEqual(saos8.config, rows('O', 15, 24));
  assert.deepEqual(saos8.show, rows('O', 26, 32));
  assert.ok(saos8.config.some(line => line.includes('cpu-interface sub-interface create')));
  assert.ok(saos8.config.some(line => line.includes('sub-port add sub-port')));
  assert.ok(!saos8.config.some(line => line.startsWith('show ')));
});

test('QinQ only generates on supported SAOS10 variants', () => {
  const out = generate({ qinq: true, innerVlan: '200' });
  assert.deepEqual(out.errors, []);
  const outer = out.config.findIndex(line => line.includes(`vtags 1 vlan-id ${out.input.vlan}`));
  const inner = out.config.findIndex(line => line.includes('vtags 2 vlan-id 200'));
  assert.ok(outer >= 0 && outer < inner);
  assert.ok(out.config.some(line => line.includes('initiate-l2-transform vlan-stack 1')));
  assert.ok(generate({ qinq: true, platform: PLATFORMS[0] }).errors.length > 0);
  assert.ok(generate({ qinq: true, vlan: '0' }).errors.length > 0);
});

test('invalid CLI tokens and numeric fields block generated configuration', () => {
  const out = generate({ name: 'ip1\nno fds fd', address: '999.1.1.1', vlan: '4095' });
  assert.ok(out.errors.length >= 3);
  assert.deepEqual(out.config, []);
  assert.ok(generate({ platform: null }).errors.length > 0);
});

test('SAOS10 generated interface names respect the 15-character device limit', () => {
  const valid = generate({ platform: PLATFORMS[0], name: '12345678901' });
  assert.deepEqual(valid.errors, []);
  assert.ok(valid.config.some(line => line.includes('interface int_12345678901')));

  const invalid = generate({ platform: PLATFORMS[0], name: '123456789012' });
  assert.ok(invalid.errors.some(error => error.includes('11 characters or fewer')));
  assert.deepEqual(invalid.config, []);
});

test('VLAN zero uses the untagged classifier on SAOS10', () => {
  const out = generate({ vlan: '0' });
  assert.ok(out.config.some(line => line.includes('CLASSIFIER_4096') && line.includes('untagged-exclude-priority-tagged')));
  assert.ok(out.config.every(line => !line.includes('vlan-id 0')));
});

test('SAOS10 subnet validation rejects broadcast /31 and network/broadcast hosts', () => {
  for (const platform of PLATFORMS.slice(0, 2)) {
    const invalid = [
      { prefix: '31', networkType: 'broadcast' },
      { address: '192.0.2.0', prefix: '24' },
      { address: '192.0.2.255', prefix: '24' },
    ];
    for (const input of invalid) {
      const out = generate({ platform, ...input });
      assert.ok(out.errors.length, JSON.stringify(input));
      assert.deepEqual(out.config, []);
    }
    for (const address of ['192.0.2.0', '192.0.2.1']) {
      const out = generate({ platform, address, prefix: '31', networkType: 'point-to-point' });
      assert.deepEqual(out.errors, []);
      assert.ok(out.config.some(line => line.includes('type point-to-point')));
    }
    assert.deepEqual(generate({ platform, address: '192.0.2.1', prefix: '24', networkType: 'broadcast' }).errors, []);
  }
});

test('broad-prefix lab warnings are scoped without imposing unverified platform limits', () => {
  for (const prefix of ['0', '1', '2']) {
    const out = generate({ address: '65.0.0.1', prefix });
    assert.deepEqual(out.errors, []);
    assert.ok(out.warnings.some(warning => warning.includes('3984 lab tests') && warning.includes('tested /2 address pairs')));
    assert.ok(out.config.some(line => line.endsWith(`prefix-length ${prefix}`)));
  }
  assert.deepEqual(generate({ address: '65.0.0.1', prefix: '3' }).warnings, []);
  for (const platform of [PLATFORMS[0], ...PLATFORMS.slice(2)])
    assert.deepEqual(generate({ platform, address: '65.0.0.1', prefix: '1' }).warnings, []);
});

test('/32 generates only a loopback with matching verification and removal on every platform', () => {
  for (const platform of PLATFORMS) {
    const out = generate({ platform, prefix: '32', name: 'lb0', address: '192.0.2.1',
      port: '', vlan: '', mtu: '', priority: '', networkType: 'broadcast', qinq: true, innerVlan: '' });
    assert.deepEqual(out.errors, []);
    assert.deepEqual(out.config, platform.startsWith('SAOS10') ? [
      'config',
      'oc-if:interfaces interface lb0 config name lb0 cn-if:type loopback',
      'oc-if:interfaces interface lb0 ipv4 addresses address 192.0.2.1 config ip 192.0.2.1 prefix-length 32',
    ] : ['interface create loopback lb0 ip 192.0.2.1']);
    assert.ok(out.show.some(line => line.includes('lb0')));
    assert.deepEqual(out.remove, platform.startsWith('SAOS10')
      ? ['config', 'no oc-if:interfaces interface lb0', 'exit'] : ['interface delete ip-interface lb0']);
    assert.ok(![...out.config, ...out.show, ...out.remove].some(line => /fd_lb0|fp8_lb0|CLASSIFIER_|vlan|sub-port|cpu-interface/.test(line)));
  }
  assert.ok(generate({ prefix: '32', role: 'Management' }).config.some(line => line.includes('role cn-if:management')));
  assert.deepEqual(generate({ prefix: '32', name: '123456789012345' }).errors, []);
  assert.ok(generate({ prefix: '32', name: '1234567890123456' }).errors.length);
  for (const input of [{ address: 'invalid' }, { name: 'bad\nname' }, { role: 'invalid' }]) {
    assert.deepEqual(generate({ prefix: '32', ...input }).config, []);
  }
});

test('SAOS10 explicitly emits requested sub-1500 MTU instead of silently using 1500', () => {
  for (const mtu of ['576', '1499']) {
    const out = generate({ mtu });
    assert.deepEqual(out.errors, []);
    assert.ok(out.config.some(line => line.includes(` mtu ${mtu} `)));
  }
  assert.ok(generate({ mtu: '1500' }).config.every(line => !line.includes(' mtu ')));
});

test('SAOS10 supports IPv6-only and IPv4 & IPv6 dual-stack routed interfaces', () => {
  const v6 = generate({ protocol: 'IPv6', ipv6Address: 'fd00:1000::1', ipv6Prefix: '64', address: 'invalid-ignored' });
  assert.deepEqual(v6.errors, []);
  assert.ok(v6.config.includes('oc-if:interfaces interface int_ip1 ipv6 addresses address fd00:1000::1 config ip fd00:1000::1 prefix-length 64'));
  assert.ok(v6.config.every(line => !line.includes('ipv4 addresses')));
  assert.ok(v6.show.includes('show ipv6 routes'));
  assert.ok(v6.show.includes('show ipv6 interfaces interface int_ip1'));
  assert.ok(!v6.show.includes('show ip route'));

  const dual = generate({ protocol: 'IPv4 & IPv6', address: '203.0.113.1', prefix: '30', ipv6Address: 'fd00:1000::1', ipv6Prefix: '64' });
  assert.deepEqual(dual.errors, []);
  assert.ok(dual.config.includes('oc-if:interfaces interface int_ip1 ipv4 addresses address 203.0.113.1 config ip 203.0.113.1 prefix-length 30'));
  assert.ok(dual.config.includes('oc-if:interfaces interface int_ip1 ipv6 addresses address fd00:1000::1 config ip fd00:1000::1 prefix-length 64'));
  assert.ok(dual.show.includes('show ip route'));
  assert.ok(dual.show.includes('show ipv6 routes'));
});

test('optional static link-local override validates and generates only on IPv6 data routed interfaces', () => {
  const command = 'oc-if:interfaces interface int_ip1 ipv6 addresses link-local address fe80::1234';
  assert.ok(generate({ protocol: 'IPv6' }).config.every(line => !line.includes('addresses link-local')));
  for (const protocol of ['IPv6', 'IPv4 & IPv6']) {
    const out = generate({ protocol, ipv6LinkLocal: 'fe80::1234' });
    assert.deepEqual(out.errors, []);
    assert.ok(out.config.includes(command));
    assert.equal(out.show.filter(line => line === 'show ip interfaces interface int_ip1').length, 1);
    assert.ok(out.remove.includes('no oc-if:interfaces interface int_ip1'));
  }
  for (const address of ['FE80:0000:0000:0000:0000:0000:0000:1234', 'fe80:0:0:0:1::1']) {
    assert.deepEqual(generate({ protocol: 'IPv6', ipv6LinkLocal: address }).errors, []);
  }
  for (const address of ['fe80:0:0:1::1', 'fe81::1', 'fd00::1', 'ff02::1', 'fe80::1/64', 'fe80::1\nno fds', 'fe80:::1']) {
    const out = generate({ protocol: 'IPv6', ipv6LinkLocal: address });
    assert.ok(out.errors.some(error => error.includes('fe80::/64')), address);
    assert.deepEqual(out.config, []);
  }
  for (const input of [
    { protocol: 'IPv4' },
    { protocol: 'IPv6', ipv6Prefix: '128' },
    { protocol: 'IPv6', role: 'Management' },
    { protocol: 'IPv6', platform: 'SAOS6' },
  ]) {
    const out = generate({ ...input, ipv6LinkLocal: 'fe80::1234' });
    assert.ok(out.warnings.some(warning => warning.includes('not used')));
    assert.ok(out.config.every(line => !line.includes('addresses link-local')));
  }
});

test('SAOS10 supports IPv6 /128 and dual-stack loopbacks and validates IPv6 inputs', () => {
  const lb6 = generate({ protocol: 'IPv6', name: 'lb6', ipv6Address: 'fd00:ff::1', ipv6Prefix: '128', port: '', vlan: '' });
  assert.deepEqual(lb6.errors, []);
  assert.deepEqual(lb6.config, [
    'config',
    'oc-if:interfaces interface lb6 config name lb6 cn-if:type loopback',
    'oc-if:interfaces interface lb6 ipv6 addresses address fd00:ff::1 config ip fd00:ff::1 prefix-length 128',
  ]);
  assert.ok(lb6.show.includes('show ipv6 routes'));

  const lbDual = generate({ protocol: 'IPv4 & IPv6', name: 'lbdual', address: '192.0.2.1', prefix: '32', ipv6Address: 'fd00:ff::1', ipv6Prefix: '128', port: '', vlan: '' });
  assert.deepEqual(lbDual.errors, []);
  assert.equal(lbDual.config.length, 4);

  assert.ok(generate({ protocol: 'IPv4 & IPv6', prefix: '32', ipv6Prefix: '64' }).errors.some(e => e.includes('dual-stack loopback')));
  assert.ok(generate({ protocol: 'IPv6', ipv6Address: '2001:db8::1', ipv6Prefix: '64' }).warnings.some(w => w.includes('documentation')));
  assert.ok(generate({ protocol: 'IPv6', ipv6Address: '2001:0db8::1' }).warnings.some(w => w.includes('3984')));
  assert.ok(generate({ protocol: 'IPv6', ipv6Address: '3fff:0fff::1' }).warnings.some(w => w.includes('documentation')));
  assert.ok(generate({ protocol: 'IPv6', ipv6Address: '3fff:1000::1' }).warnings.every(w => !w.includes('documentation')));
  assert.ok(generate({ protocol: 'IPv6', ipv6Address: 'not-ipv6' }).errors.length > 0);
  assert.ok(generate({ protocol: 'IPv6', ipv6Prefix: '129' }).errors.length > 0);
  assert.ok(generate({ protocol: 'IPv6', platform: 'SAOS6' }).errors.some(e => e.includes('only for SAOS10')));
  assert.ok(generate({ protocol: 'bad' }).errors.length > 0);
});
