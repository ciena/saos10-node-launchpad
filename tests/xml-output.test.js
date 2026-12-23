import test from 'node:test';
import assert from 'node:assert/strict';
import { parseXml } from '@node-net/netconf/core';
import { displayXmlSection, xmlBundle, xmlSection } from '../src/generator/xml-output.js';
import * as EvcEngine from '../src/generator/l2evc.js';
import * as Ip from '../src/generator/l3ip.js';
import * as SatEngine from '../src/generator/sat.js';
import { generate as legacyGenerate, generateSat as legacyGenerateSat, legacyL2Defaults } from '../src/generator/legacy-fixtures.js';
import { ipXmlConfig, ipXmlRemoval } from '../src/generator/ip-xml.js';
import { satXmlGeneratorConfig, satXmlGeneratorOps, satXmlGeneratorRemoval, satXmlReflectorConfig, satXmlReflectorOps, satXmlReflectorRemoval } from '../src/generator/sat-xml.js';
import { evcXmlConfig, evcXmlFixedCos, evcXmlGlobalCfm, evcXmlOneTime, evcXmlRemoval, evcXmlVerification } from '../src/ui/EvcXml.ts';
import { buildEvcRemovalIntent } from '../src/ui/EvcCandidate.ts';
import { buildEvcRemovalConfigs } from '../src/generator/evc-remove-config.ts';
import { buildEvcCreateDraft } from '../src/generator/evc-create-draft.ts';
import { buildEvcIntent } from '../src/ui/EvcCandidate.ts';

// Expected XML is pinned to the pre-1.5.41 builder defaults (UNI-UNI on VLAN 101, SAT in-service on port 6).
const Evc = { ...EvcEngine, defaults: legacyL2Defaults, generate: legacyGenerate };
const Sat = { ...SatEngine, generate: legacyGenerateSat };

test('display removes RPC caveats but preserves unverified command placeholders', () => {
  const section = xmlSection('Verify', 'SAOS10', [
    'show ip route', 'show flow-points flow-point fp1_test', 'unknown --- --> <tag>',
  ]);
  const displayed = displayXmlSection(section);
  assert.equal(displayed.incomplete, true);
  assert.equal(displayed.blocks.length, 5);
  for (const block of displayed.blocks.slice(0, 4)) {
    assert.ok(block.startsWith('<rpc '));
    assert.doesNotMatch(block, /INCOMPLETE|partial read|Verify target/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  assert.match(displayed.blocks[4], /NETCONF equivalent not verified/);
  assert.equal(parseXml(`<root>${displayed.blocks[4]}</root>`).elements.length, 0);
  const bundle = xmlBundle([{ sections: [section] }]);
  assert.match(bundle, /NETCONF equivalents are not verified/);
  assert.match(bundle, /unknown/);
  assert.doesNotMatch(bundle, /partial read|Verify target/);

  const supported = displayXmlSection(xmlSection('Verify', 'SAOS10', ['show ip route']));
  assert.equal(supported.incomplete, false);
  assert.doesNotMatch(xmlBundle([{ sections: [supported] }]), /INCOMPLETE/);
  const legacy = xmlSection('Verify', 'SAOS8', ['show ip route']);
  assert.deepEqual(displayXmlSection(legacy), legacy);
});

test('unsupported commands remain non-executable comments, including hostile comment text', () => {
  const section = xmlSection('Config', 'SAOS10', ['config', 'unknown --- --> <tag>', 'exit']);
  assert.equal(section.incomplete, true);
  assert.equal(section.blocks.length, 1);
  assert.match(section.blocks[0], /INCOMPLETE/);
  const root = parseXml(`<root>${section.blocks[0]}</root>`);
  assert.equal(root.elements.length, 0);
});

test('flow-point verification emits separate well-formed partial read RPCs', () => {
  const section = xmlSection('Verify', 'SAOS10', ['show flow-points flow-point fp1_test']);
  assert.equal(section.blocks.length, 3);
  assert.equal(section.incomplete, true);
  for (const [index, block] of section.blocks.entries()) {
    assert.match(block, /INCOMPLETE: partial read/);
    const root = parseXml(block);
    assert.equal(root.name, 'rpc');
    assert.equal(root.ns, 'urn:ietf:params:xml:ns:netconf:base:1.0');
    assert.equal(root.attributes.find(attribute => attribute.name === 'message-id')?.value, String(index + 1));
  }
  const statistics = xmlSection('SAT statistics', 'SAOS10', ['show flow-points flow-point fp1_test statistics']);
  assert.deepEqual(statistics.blocks, section.blocks);
});

test('populated MAC FDB verification emits a scoped read-only NETCONF GET', () => {
  const command = 'show mac-fdbs forwarding-domain vplstest1111';
  const section = xmlSection('Verify', 'SAOS10', [command]);
  const [block] = section.blocks;
  assert.equal(section.incomplete, true);
  assert.match(block, /VERIFIED SHAPE \(one populated FDB\).*GET for vplstest1111 matched the CLI table/);
  assert.ok(!block.includes('<edit-config'));
  const rpc = parseXml(block);
  assert.equal(rpc.name, 'rpc');
  assert.equal(rpc.ns, 'urn:ietf:params:xml:ns:netconf:base:1.0');
  assert.match(block, /<fdbs-state xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-mac-management"><fdb>/);
  assert.match(block, /<name>vplstest1111<\/name>/);
  assert.match(xmlBundle([{ sections: [section] }]), /fdbs-state/);

  const unsafe = xmlSection('Verify', 'SAOS10', ['show mac-fdbs forwarding-domain bad --> <rpc>']);
  assert.ok(!unsafe.blocks[0].includes('<rpc xmlns='));
  assert.equal(parseXml(`<root>${unsafe.blocks[0]}</root>`).elements.length, 0);
  const legacy = xmlSection('Verify', 'SAOS8', [command]);
  assert.equal(legacy.format, 'CLI');
  assert.match(legacy.blocks[0], /show mac-fdbs forwarding-domain vplstest1111/);
});

test('named IPv4 and IPv6 interface verification emits labeled partial reads', () => {
  for (const [command, family] of [['ip', 'ipv4'], ['ipv6', 'ipv6']]) {
    const section = xmlSection('Verify', 'SAOS10', [`show ${command} interfaces interface int_ip1`]);
    assert.equal(section.blocks.length, 1);
    assert.match(section.blocks[0], /INCOMPLETE: partial IP interface read/);
    assert.match(section.blocks[0], /<name>int_ip1<\/name>/);
    assert.ok(section.blocks[0].includes(`<${family} xmlns="http://ciena.com/ns/yang/ciena-openconfig-if-ip">`));
    assert.equal(parseXml(section.blocks[0]).name, 'rpc');
  }
  for (const command of ['show ip interfaces interface x<bad>', 'show ip interfaces interface abcdefghijklmnop']) {
    assert.ok(xmlSection('Verify', 'SAOS10', [command]).blocks.every(block => !block.includes('<rpc')));
  }
});

test('default-VRF route reads are bounded by exact CLI command and warn about differences', () => {
  for (const [command, family] of [['show ip route', 'ipv4'], ['show ipv6 routes', 'ipv6']]) {
    const section = xmlSection('Verify', 'SAOS10', [command]);
    assert.equal(section.incomplete, true);
    assert.equal(section.blocks.length, 1);
    assert.match(section.blocks[0], /additional or inactive routes.*may be large/);
    assert.match(section.blocks[0], /<rib-state xmlns="http:\/\/ciena.com\/ns\/yang\/ciena\/ciena-rib"><vrf>/);
    assert.ok(section.blocks[0].includes(`<name>default</name><${family}/>`));
    assert.equal(parseXml(section.blocks[0]).name, 'rpc');
  }
  for (const command of ['show ip route vrf other', 'show ipv6 routes vrf other', 'show ip routes'])
    assert.ok(!xmlSection('Verify', 'SAOS10', [command]).blocks[0].includes('<rpc'));
  assert.equal(xmlSection('Verify', 'SAOS8', ['show ip route']).format, 'CLI');
});

test('IP brief reads select summary fields and warn about unassigned and extra interfaces', () => {
  for (const [command, family] of [['show ip interface brief', 'ipv4'], ['show ipv6 interfaces brief', 'ipv6']]) {
    const section = xmlSection('Verify', 'SAOS10', [command]);
    assert.equal(section.incomplete, true);
    assert.match(section.blocks[0], /additional interfaces, omit unassigned addresses.*may be large/);
    assert.match(section.blocks[0], /<interface><name\/>/);
    assert.match(section.blocks[0], /<oper-status\/>/);
    assert.match(section.blocks[0], /<underlay-binding xmlns="http:\/\/ciena.com\/ns\/yang\/ciena-underlay-binding">/);
    assert.ok(section.blocks[0].includes(`<${family} xmlns="http://ciena.com/ns/yang/ciena-openconfig-if-ip">`));
    assert.equal(parseXml(section.blocks[0]).name, 'rpc');
  }
  assert.ok(!xmlSection('Verify', 'SAOS10', ['show ip interface brief vrf other']).blocks[0].includes('<rpc'));
  assert.equal(xmlSection('Verify', 'SAOS8', ['show ip interface brief']).format, 'CLI');
});

test('CFM verification emits scoped partial operational reads and rejects unsafe identifiers', () => {
  const section = xmlSection('Verify', 'SAOS10', [
    'show cfm meps', 'show cfm remote-meps',
    'show cfm meps md-id md3 ma-id tony123 local-mep-id 1',
    'show cfm delay-measurements md-id md3 ma-id tony123 local-mep-id 1',
    'show cfm delay-measurements md-id md3 ma-id tony123 local-mep-id 1 fdr-stats ifdv-stats meas-stats',
    'show cfm synthetic-loss-measurement md-id md3 ma-id tony123 local-mep-id 1',
    'show cfm synthetic-loss-measurement md-id md3 ma-id tony123 local-mep-id 1 fl-stats meas-stats avail-stats',
  ]);
  assert.equal(section.blocks.length, 7);
  section.blocks.forEach(block => {
    assert.match(block, /INCOMPLETE: partial CFM operational read/);
    assert.equal(parseXml(block).name, 'rpc');
  });
  assert.match(section.blocks[0], /<maintenance-association-end-point>/);
  assert.match(section.blocks[1], /<remote-mep>/);
  assert.match(section.blocks[2], /<md-id>md3<\/md-id><ma-id>tony123<\/ma-id><mep-identifier>1<\/mep-identifier>/);
  for (const block of section.blocks.slice(3, 5))
    assert.match(block, /<delay-measurement-current-stats xmlns="http:\/\/www.ciena.com\/ns\/yang\/ciena-soam-pm">/);
  for (const block of section.blocks.slice(5))
    assert.match(block, /<loss-measurement-current-stats xmlns="http:\/\/www.ciena.com\/ns\/yang\/ciena-soam-pm">/);
  for (const command of [
    'show cfm meps md-id md3 ma-id bad<xml> local-mep-id 1',
    'show cfm meps md-id md3 ma-id ma1 local-mep-id 8192',
    'show cfm meps md-id md3 ma-id ma1 local-mep-id 1 fdr-stats ifdv-stats meas-stats',
  ]) assert.ok(!xmlSection('Verify', 'SAOS10', [command]).blocks[0].includes('<rpc'));
});

test('bounded port reads use the interactive filters and reject unsupported identities', () => {
  const section = xmlSection('Verify', 'SAOS10', [
    'show ettps ettp 1/2 statistics', 'show logical-ports logical-port lag-1',
    'show ettps ettp 257 statistics',
  ]);
  assert.equal(section.blocks.length, 4);
  for (const block of section.blocks.slice(0, 3)) {
    assert.match(block, /INCOMPLETE: partial/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  assert.match(section.blocks[0], /<name>1\/2<\/name><state><counters\/><\/state>/);
  assert.match(section.blocks[1], /<logical-ports xmlns="urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port">/);
  assert.match(section.blocks[2], /<logical-port-oper-status/);
  assert.match(section.blocks[3], /NETCONF equivalent not verified/);
  assert.ok(!section.blocks[3].includes('<rpc'));
});

test('legacy endpoints retain labeled CLI and bundles include warnings and safety notes', () => {
  const cli = ['benchmark disable', 'config save'];
  const legacy = xmlSection('Reflector', 'SAOS8', cli);
  const xml = xmlSection('Generator', 'SAOS10', ['sat stop test-instances test-instance demo']);
  assert.match(legacy.title, /SAOS8 CLI/);
  assert.deepEqual(legacy.blocks, [cli.join('\n')]);
  const bundle = xmlBundle([{ note: 'Capture statistics first.', sections: [xml, legacy] }]);
  assert.match(bundle, /NOTE: Capture statistics first/);
  assert.match(bundle, /INCOMPLETE/);
  assert.match(bundle, /SAOS8 CLI/);
  assert.ok(bundle.indexOf(xml.blocks[0]) < bundle.indexOf(legacy.blocks[0]));
});

test('SAT emits tested KPI and generator edits while preserving remaining placeholders', () => {
  const out = Sat.generate({ kpiProfileName: 'snlxkpi1' });
  assert.deepEqual(out.errors, []);
  const section = satXmlGeneratorConfig(out);
  const rpc = section.blocks.filter(block => block.includes('<rpc'));
  assert.equal(rpc.length, 5);
  assert.match(rpc[0], /affects all SAT tests/);
  assert.match(rpc[1], /Other SAT operations are missing/);
  assert.match(rpc[1], /<pcp-value>4<\/pcp-value>/);
  assert.match(rpc[2], /<test-profile>/);
  assert.match(rpc[3], /<entity>/);
  assert.match(rpc[4], /<test-instance>/);
  rpc.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const outage = satXmlGeneratorConfig(Sat.generate({ benchmarkType: 'outage', kpiProfileName: 'snlxkpi1' }));
  const outageKpi = outage.blocks.find(block => block.includes('<kpi-profile>'));
  assert.ok(outageKpi);
  assert.match(outageKpi, /<max-num-outages>0<\/max-num-outages><single-outage-max>1<\/single-outage-max><sum-outages-max>2<\/sum-outages-max>/);
  assert.equal(parseXml(outageKpi).name, 'rpc');
  const outageProfile = outage.blocks.find(block => block.includes('<test-profile>'));
  assert.ok(outageProfile);
  assert.match(outageProfile, /verified only on 5171/);
  assert.match(outageProfile, /<outage-test>true<\/outage-test>/);
  assert.equal(parseXml(outageProfile).name, 'rpc');
  const otherPcp = satXmlGeneratorConfig(Sat.generate({ benchmarkType: 'outage', priorityCodePoints: ['pcp3'] }));
  assert.ok(otherPcp.blocks.some(block => block.includes('<pcp-value>3</pcp-value>') && block.includes('<max-num-outages>0</max-num-outages>')));
  const legacy = satXmlGeneratorConfig(Sat.generate({ generatorPlatform: 'SAOS8' }));
  assert.equal(legacy.format, 'CLI');
});

test('SAT outage profile and result read are restricted to the verified shape', () => {
  const input = { benchmarkType: 'outage', name: 'snlxout1', kpiProfileName: 'snlxkpi1' };
  for (const change of [
    { outageBandwidth: '2' }, { outageFrameSize: '128' },
    { pcpValidation: false }, { name: 'bad<name' },
  ]) {
    const section = satXmlGeneratorConfig(Sat.generate({ ...input, ...change }));
    assert.ok(!section.blocks.some(block => block.includes('<test-profile>')));
  }
  for (const generatorPlatform of ['SAOS6', 'SAOS8']) {
    const out = Sat.generate({ ...input, generatorPlatform });
    assert.equal(satXmlGeneratorConfig(out).format, 'CLI');
    assert.equal(satXmlGeneratorOps(out, 'Operations', out.generatorOps).format, 'CLI');
  }
  const out = Sat.generate(input);
  const reads = satXmlGeneratorOps(out, 'Operations', out.generatorOps).blocks
    .filter(block => block.includes('<sat-state'));
  assert.equal(reads.length, 2);
  assert.doesNotMatch(reads[0], /gen-test-session-outage-results/);
  assert.match(reads[1], /<gen-test-session-outage-results>/);
  assert.match(reads[1], /outage results tested on 5170 and 5171/);
  assert.doesNotMatch(reads[1], /gen-test-session-throughput-results/);
  assert.equal(parseXml(reads[1]).name, 'rpc');
});

test('SAT KPI edits cover verified priorities and untagged without broadening other cases', () => {
  const tagged = Sat.generate({ name: 'snlxverify', kpiProfileName: 'snlxverifyprio', priorityCodePoints: Array.from({ length: 8 }, (_, i) => `pcp${i}`) });
  assert.deepEqual(tagged.errors, []);
  const blocks = satXmlGeneratorConfig(tagged).blocks;
  for (const pcp of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const block = blocks.find(item => item.includes(`<pcp-value>${pcp}</pcp-value>`));
    assert.ok(block);
    assert.equal(parseXml(block).name, 'rpc');
  }
  const untagged = Sat.generate({ name: 'snlxverify', kpiProfileName: 'snlxverifyuntag', vlan: '0', encapType: 'untagged' });
  assert.deepEqual(untagged.errors, []);
  const block = satXmlGeneratorConfig(untagged).blocks.find(item => item.includes('<untagged>'));
  assert.ok(block);
  assert.equal(parseXml(block).name, 'rpc');
  const outage = satXmlGeneratorConfig(Sat.generate({ benchmarkType: 'outage', vlan: '0', encapType: 'untagged' }));
  assert.ok(outage.blocks.some(item => item.includes('<untagged>') && item.includes('<max-num-outages>0</max-num-outages>')));
  const invalid = satXmlGeneratorConfig(Sat.generate({ kpiProfileName: 'bad<xml' }));
  assert.ok(!invalid.blocks.some(item => item.includes('<kpi-profile>')));
  assert.equal(satXmlGeneratorConfig(Sat.generate({ generatorPlatform: 'SAOS8' })).format, 'CLI');
});

test('fixed CoS XML emits the tested maps in order', () => {
  for (const [cos, value] of [['0', 0], ['1', 8], ['2', 16], ['3', 24], ['4', 32], ['5', 40], ['6', 48], ['7', 56]]) {
    const out = Evc.generate({ left: { fixedCos: cos }, cfm: { enabled: false } });
    const blocks = evcXmlFixedCos(out, 'left').blocks;
    assert.equal(blocks.length, 17);
    assert.match(blocks[0], new RegExp(`<non-conforming-cos>${value}</non-conforming-cos>`));
    assert.match(blocks[1], /<name>pcp0<\/name><pcp>0<\/pcp><dei>disabled<\/dei>/);
    assert.match(blocks[9], /<name>pcp0-dei<\/name><pcp>0<\/pcp><dei>enabled<\/dei>/);
    for (const block of blocks) {
      assert.match(block, /shared map/);
      assert.match(block, new RegExp(`<name>fixed_${value}</name>`));
      assert.equal(parseXml(block).name, 'rpc');
    }
    if (cos === '5') assert.match(blocks[0], /synthetic map name.*Existing entries may conflict/);
  }
  const other = Evc.generate({ left: { fixedCos: '8' }, cfm: { enabled: false } });
  assert.ok(evcXmlFixedCos(other, 'left').blocks.every(block => !block.includes('<rpc')));
  const right = Evc.generate({ right: { fixedCos: '2' }, cfm: { enabled: false } });
  assert.equal(evcXmlFixedCos(right, 'right').blocks.filter(block => block.includes('<rpc')).length, 17);
  const device392 = Evc.generate({ device: Evc.DEVICE_392X, left: { fixedCos: '2' }, cfm: { enabled: false } });
  assert.ok(evcXmlFixedCos(device392, 'left').blocks.every(block => !block.includes('<rpc')));
});

test('global CFM emits the verified level 0-7 domain merges', () => {
  const out = Evc.generate({});
  const blocks = evcXmlGlobalCfm(out).blocks;
  const mapped = blocks.filter(block => block.includes('<rpc'));
  assert.equal(mapped.length, 9);
  const expected = '<rpc message-id="7" xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option><config><cfm-global-config xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm"><admin-state>enable</admin-state></cfm-global-config></config></edit-config></rpc>';
  const ns = 'urn:ietf:params:xml:ns:netconf:base:1.0';
  assert.equal(parseXml(mapped[0]).child('edit-config', ns).toString(),
    parseXml(expected).child('edit-config', ns).toString());
  for (const [level, block] of mapped.slice(1).entries()) {
    assert.equal(parseXml(block).name, 'rpc');
    assert.ok(block.includes(`<id>md${level}</id><name-type>character-string</name-type><name>md${level}</name><md-level>${level}</md-level>`));
    assert.match(block, /modify an existing shared domain.*associations/);
  }
  const disabled = evcXmlGlobalCfm(Evc.generate({ cfm: { globalAdmin: 'disable' } }));
  assert.ok(disabled.blocks.some(block => block.includes('<admin-state>disable</admin-state>')));
  const policy = evcXmlGlobalCfm(Evc.generate({ cfm: { globalMapPolicy: 'fp-inherit' } }));
  const policyBlock = policy.blocks.find(block => block.includes('<frame-to-cos-map-policy>fp-inherit</frame-to-cos-map-policy>'));
  assert.ok(policyBlock);
  assert.equal(parseXml(policyBlock).name, 'rpc');
  assert.match(policyBlock, /<admin-state>enable<\/admin-state>/);
  const defaultPolicy = evcXmlGlobalCfm(Evc.generate({ cfm: { globalAdmin: 'disable', globalMapPolicy: 'default' } }));
  assert.ok(defaultPolicy.blocks.some(block => block.includes('<admin-state>disable</admin-state><frame-to-cos-map-policy>default</frame-to-cos-map-policy>')));
  const policy392 = evcXmlGlobalCfm(Evc.generate({ device: Evc.DEVICE_392X, cfm: { globalMapPolicy: 'fp-inherit' } }));
  assert.ok(policy392.blocks.some(block => block.includes('frame-to-cos-map-policy') && !block.includes('<rpc')));
  const custom = Evc.generate({ cfm: { mdId: 'snlxmd01', mdLevel: '3' } });
  assert.match(evcXmlGlobalCfm(custom).blocks.at(-1), /<id>snlxmd01<\/id>/);
  const cfm392 = evcXmlGlobalCfm(Evc.generate({ device: Evc.DEVICE_392X }));
  assert.ok(cfm392.blocks.some(block => block.includes('<admin-state>enable</admin-state>')));
  assert.ok(cfm392.blocks.some(block => block.includes('<id>md3</id>')));
  assert.ok(cfm392.blocks.some(block => block.includes('<id>md2</id>') && block.includes('<md-level>2</md-level>')));
  for (let level = 0; level <= 7; level++)
    assert.ok(cfm392.blocks.some(block => block.includes(`<id>md${level}</id>`) && block.includes(`<md-level>${level}</md-level>`)));
  const disable392 = evcXmlGlobalCfm(Evc.generate({ device: Evc.DEVICE_392X, cfm: { globalAdmin: 'disable' } }));
  assert.ok(disable392.blocks.some(block => block.includes('<admin-state>disable</admin-state>')));
  const unsafe = evcXmlGlobalCfm(Evc.generate({ cfm: { mdId: 'unsafe<domain>', mdLevel: '3' } }));
  assert.ok(unsafe.blocks.some(block => block.includes('unsafe<domain>') && !block.includes('<rpc')));
});

test('one-time shared prerequisite samples emit individually copyable tested edits', () => {
  const out = Evc.generate({});
  const classifiers = evcXmlOneTime(out, 'classifiers');
  const l2cp = evcXmlOneTime(out, 'l2cp');
  const meters = evcXmlOneTime(out, 'meters');
  assert.equal(classifiers.blocks.length, 3);
  assert.equal(l2cp.blocks.length, 26);
  assert.equal(meters.blocks.length, 6);
  for (const section of [classifiers, l2cp, meters]) {
    assert.equal(section.incomplete, true);
    for (const block of section.blocks) {
      assert.match(block, /shared prerequisite merge.*modify an existing shared object/);
      assert.equal(parseXml(block).name, 'rpc');
      assert.match(block, /<default-operation>merge<\/default-operation>/);
    }
  }
  assert.match(classifiers.blocks[0], /<name>CLASSIFIER_4096<\/name>.*<untagged-exclude-priority-tagged>false/);
  assert.match(classifiers.blocks[1], /<name>CLASSIFIER_4097<\/name>.*<vtags><tag>1<\/tag><\/vtags>/);
  assert.match(classifiers.blocks[2], /<name>CLASSIFIER_L2cp<\/name>.*<l2cp-exclude-priority-tagged>false/);
  assert.match(l2cp.blocks[0], /<fixed-cos>40<\/fixed-cos>/);
  assert.match(l2cp.blocks[25], /<protocol>esmc<\/protocol><untagged-disposition>forward/);
  assert.match(meters.blocks[0], /<name>BP_PROFILE_1<\/name><cir>100000<\/cir><eir>900000<\/eir><cbs>128<\/cbs><ebs>1280<\/ebs>/);
  assert.match(meters.blocks[5], /<name>BP_PROFILE_9.9<\/name><cir>9900000<\/cir><cbs>4000<\/cbs>/);
  assert.doesNotMatch(meters.blocks[5], /<eir>|<ebs>/);
  const classifiers392 = evcXmlOneTime(Evc.generate({ device: Evc.DEVICE_392X }), 'classifiers');
  assert.equal(classifiers392.blocks.length, 3);
  for (const block of classifiers392.blocks) {
    assert.match(block, /tested on 3926v2/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  const l2cp392 = evcXmlOneTime(Evc.generate({ device: Evc.DEVICE_392X }), 'l2cp');
  assert.equal(l2cp392.blocks.length, 26);
  for (const block of l2cp392.blocks) assert.equal(parseXml(block).name, 'rpc');
  const meters392 = evcXmlOneTime(Evc.generate({ device: Evc.DEVICE_392X }), 'meters');
  assert.equal(meters392.blocks.length, 6);
  for (const block of meters392.blocks) assert.equal(parseXml(block).name, 'rpc');
});

test('SAT default tagged profile maps bounded rates, frames and test types', () => {
  const out = Sat.generate({ name: 'snlxdef1', reflectorMac: '02:00:00:00:00:01' });
  assert.deepEqual(out.errors, []);
  const profile = satXmlGeneratorConfig(out).blocks.find(block => block.includes('<test-profile>'));
  assert.match(profile, /<excess-bandwidth>500<\/excess-bandwidth>/);
  assert.match(profile, /<kpi-profile-name>CLI_no_loss_saos10<\/kpi-profile-name>/);
  assert.equal(parseXml(profile).name, 'rpc');
  assert.match(profile, /frame lists and test flags may retain extra values.*non-atomic/);
  for (const [bandwidth, frameSizes, testTypes] of [['1', '64', ['throughput']], ['10', '128', ['latency']], ['100', '1518', ['frameloss']], ['1000', '9000', ['pdv']], ['10000', '64,128,9000', ['throughput', 'latency', 'frameloss', 'pdv']]]) {
    const mapped = satXmlGeneratorConfig(Sat.generate({ name: 'snlxdef1', bandwidth, frameSizes, testTypes, reflectorMac: '02:00:00:00:00:01' })).blocks.find(block => block.includes('<test-profile>'));
    assert.equal(parseXml(mapped).name, 'rpc');
    assert.ok(mapped.includes(`<bandwidth>${bandwidth}</bandwidth><excess-bandwidth>${bandwidth}</excess-bandwidth>`));
    for (const type of ['throughput', 'latency', 'frameloss', 'pdv'])
      assert.equal(mapped.includes(`<${type}-test>true</${type}-test>`), testTypes.includes(type));
  }
  for (const change of [{ bandwidth: '10001' }, { frameSizes: '16000' }, { frameSizes: '64,64' }, { maxSearches: '2' }]) {
    const changed = Sat.generate({ name: 'snlxdef1', ...change });
    assert.ok(satXmlGeneratorConfig(changed).blocks.some(block => block.includes('sat test-profile') && !block.includes('<rpc')));
  }
});

test('SAT tagged extended profile maps test flags and bounded representative rates and frames', () => {
  const input = { name: 'snlxprof2', kpiProfileName: 'snlxkpi2', bandwidth: '1', frameSizes: '64', testTypes: ['throughput'], reflectorMac: '02:00:00:00:00:01' };
  const out = Sat.generate(input);
  assert.deepEqual(out.errors, []);
  const section = satXmlGeneratorConfig(out);
  const profile = section.blocks.find(block => block.includes('<test-profile>'));
  assert.equal(parseXml(profile).name, 'rpc');
  assert.match(profile, /<bandwidth>1<\/bandwidth>/);
  assert.match(profile, /<frame-size>64<\/frame-size>/);
  assert.match(profile, /representative rates and frame lists tested.*frame lists and test flags may retain extra values.*non-atomic.*modify existing shared resources/);
  for (const [bandwidth, frameSizes] of [['10', '128'], ['100', '1518'], ['1000', '9000'], ['10000', '64,128,9000'], ['500', '256,512']]) {
    const mapped = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth, frameSizes })).blocks.find(block => block.includes('<test-profile>'));
    assert.equal(parseXml(mapped).name, 'rpc');
    assert.ok(mapped.includes(`<bandwidth>${bandwidth}</bandwidth>`));
    for (const size of frameSizes.split(',')) assert.ok(mapped.includes(`<frame-size>${size}</frame-size>`));
  }
  const types = ['throughput', 'latency', 'frameloss', 'pdv'];
  for (let mask = 1; mask < 16; mask++) {
    const selected = types.filter((_, bit) => mask & (1 << bit));
    const mapped = satXmlGeneratorConfig(Sat.generate({ ...input, testTypes: selected })).blocks.find(block => block.includes('<test-profile>'));
    assert.equal(parseXml(mapped).name, 'rpc');
    for (const type of types) assert.equal(mapped.includes(`<${type}-test>true</${type}-test>`), selected.includes(type));
  }
  for (const change of [{ bandwidth: '10001' }, { frameSizes: '16000' }, { frameSizes: '64,128,512,1518' }, { frameSizes: '64,64' }, { maxSearches: '2' }]) {
    const changed = satXmlGeneratorConfig(Sat.generate({ ...input, ...change }));
    assert.ok(changed.blocks.some(block => block.includes('sat test-profile') && !block.includes('<rpc')));
  }
  assert.equal(satXmlGeneratorConfig(Sat.generate({ ...input, generatorPlatform: 'SAOS8' })).format, 'CLI');
});

test('SAT untagged profile maps test flags and bounded representative rates and frames', () => {
  const input = { name: 'snlxuntag2', kpiProfileName: 'snlxkpunt2', bandwidth: '1', frameSizes: '64', testTypes: ['throughput'], reflectorMac: '02:00:00:00:00:01', vlan: '0', encapType: 'untagged' };
  const out = Sat.generate(input);
  assert.deepEqual(out.errors, []);
  const section = satXmlGeneratorConfig(out);
  const profile = section.blocks.find(block => block.includes('<test-profile>'));
  assert.equal(parseXml(profile).name, 'rpc');
  assert.match(profile, /<encap-type>untagged<\/encap-type>/);
  assert.doesNotMatch(profile, /<c-vid>|<c-pcp>|<tpid>/);
  assert.match(profile, /representative rates and frame lists tested.*frame lists and test flags may retain extra values.*non-atomic.*modify existing shared resources/);
  for (const [bandwidth, frameSizes] of [['10', '128'], ['100', '1518'], ['1000', '9000'], ['10000', '64,128,9000'], ['500', '256,512']]) {
    const mapped = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth, frameSizes })).blocks.find(block => block.includes('<test-profile>'));
    assert.equal(parseXml(mapped).name, 'rpc');
    assert.ok(mapped.includes(`<bandwidth>${bandwidth}</bandwidth>`));
    for (const size of frameSizes.split(',')) assert.ok(mapped.includes(`<frame-size>${size}</frame-size>`));
  }
  const types = ['throughput', 'latency', 'frameloss', 'pdv'];
  for (let mask = 1; mask < 16; mask++) {
    const selected = types.filter((_, bit) => mask & (1 << bit));
    const mapped = satXmlGeneratorConfig(Sat.generate({ ...input, testTypes: selected })).blocks.find(block => block.includes('<test-profile>'));
    assert.equal(parseXml(mapped).name, 'rpc');
    for (const type of types) assert.equal(mapped.includes(`<${type}-test>true</${type}-test>`), selected.includes(type));
  }
  for (const change of [{ bandwidth: '10001' }, { frameSizes: '16000' }, { frameSizes: '64,128,512,1518' }, { frameSizes: '64,64' }, { maxSearches: '2' }]) {
    const changed = satXmlGeneratorConfig(Sat.generate({ ...input, ...change }));
    assert.ok(changed.blocks.some(block => block.includes('sat test-profile') && !block.includes('<rpc')));
  }
  assert.equal(satXmlGeneratorConfig(Sat.generate({ ...input, generatorPlatform: 'SAOS8' })).format, 'CLI');
});

test('SAT custom duration maps bounded tagged and untagged profiles', () => {
  for (const encapsulation of [{}, { vlan: '0', encapType: 'untagged' }]) {
    const input = { name: 'snlxdu1', kpiProfileName: 'snlxdukpi', bandwidth: '500',
      frameSizes: '64,128,9000', testTypes: ['throughput'], duration: 'Custom',
      reflectorMac: '02:00:00:00:00:01', ...encapsulation };
    for (const minutes of ['15', '60', '123', '65535']) {
      const out = Sat.generate({ ...input, customDuration: minutes });
      assert.deepEqual(out.errors, []);
      const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      assert.ok(block.includes(`<duration>tCustom</duration><custom-duration>${minutes}</custom-duration>`));
      assert.match(block, /15, 60 and 65535 minutes tested; intermediate values representative/);
      assert.match(block, /test combinations tested at 60 minutes; parameter cross-combinations representative/);
    }
    const types = ['throughput', 'latency', 'frameloss', 'pdv'];
    for (let mask = 1; mask < 16; mask++) {
      const testTypes = types.filter((_, bit) => mask & (1 << bit));
      const block = satXmlGeneratorConfig(Sat.generate({ ...input, customDuration: '60', testTypes }))
        .blocks.find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      for (const type of types) assert.equal(block.includes(`<${type}-test>true</${type}-test>`), testTypes.includes(type));
    }
    for (const [bandwidth, frameSizes] of [['1', '64'], ['10000', '9000'], ['501', '256,512']]) {
      const block = satXmlGeneratorConfig(Sat.generate({ ...input, customDuration: '60', bandwidth, frameSizes }))
        .blocks.find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      assert.ok(block.includes(`<bandwidth>${bandwidth}</bandwidth>`));
      for (const size of frameSizes.split(',')) assert.ok(block.includes(`<frame-size>${size}</frame-size>`));
    }
    for (const change of [{ bandwidth: '10001' }, { frameSizes: '64,64' }, { maxSearches: '2' },
      { customDuration: '14' }, { customDuration: '65536' }]) {
      const section = satXmlGeneratorConfig(Sat.generate({ ...input, customDuration: '60', ...change }));
      assert.ok(section.blocks.every(item => !item.includes('<test-profile>')));
    }
  }
});

test('SAT standard throughput profiles map bounded DSCP values in the tested shape', () => {
  for (const encapsulation of [{}, { vlan: '0', encapType: 'untagged' }]) {
    const input = { name: 'snlxds1', kpiProfileName: 'snlxdkpi', bandwidth: '500',
      frameSizes: '64,128,9000', testTypes: ['throughput'],
      reflectorMac: '02:00:00:00:00:01', ...encapsulation };
    for (const dscp of ['1', '32', '47', '63']) {
      const block = satXmlGeneratorConfig(Sat.generate({ ...input, dscp })).blocks
        .find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      assert.ok(block.includes(`<dscp>${dscp}</dscp>`));
      assert.match(block, /DSCP 0 and 46 tested with all test-type combinations/);
    }
    for (const change of [{ bandwidth: '501' }, { frameSizes: '64' },
      { duration: 'Custom', customDuration: '60' }, { dscp: '64' }]) {
      const blocks = satXmlGeneratorConfig(Sat.generate({ ...input, dscp: '1', ...change })).blocks;
      assert.ok(blocks.every(item => !item.includes('<test-profile>')));
    }
  }
});

test('SAT DSCP profiles support the tested throughput with latency or frame loss', () => {
  for (const encapsulation of [{}, { vlan: '0', encapType: 'untagged' }]) {
    for (const type of ['latency', 'frameloss']) {
      const out = Sat.generate({ name: 'snlxds46', kpiProfileName: 'snlxdkpi46',
      dscp: '46', bandwidth: '500', frameSizes: '64,128,9000',
      testTypes: ['throughput', type], ...encapsulation });
      assert.deepEqual(out.errors, []);
      const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      assert.ok(block.includes(`<throughput-test>true</throughput-test><${type}-test>true</${type}-test>`));
      assert.match(block, /<dscp>46<\/dscp>/);
      assert.match(block, /DSCP 0 and 46 tested with all test-type combinations/);
    }
  }
  for (const change of [{ bandwidth: '501' },
    { frameSizes: '64' }, { duration: 'Custom', customDuration: '60' }]) {
    const out = Sat.generate({ name: 'snlxds46', kpiProfileName: 'snlxdkpi46',
      dscp: '46', bandwidth: '500', frameSizes: '64,128,9000',
      testTypes: ['throughput', 'latency'], ...change });
    assert.ok(satXmlGeneratorConfig(out).blocks.every(item => !item.includes('<test-profile>')));
  }
});

test('SAT tagged latency-only DSCP profiles are bounded to the replayed shape', () => {
  const input = { name: 'snlxds46', kpiProfileName: 'snlxdkpi46', dscp: '46',
    bandwidth: '500', frameSizes: '64,128,9000', testTypes: ['latency'] };
  for (const dscp of ['1', '44', '45', '46', '63']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, dscp })).blocks.find(item => item.includes('<test-profile>'));
    assert.equal(parseXml(block).name, 'rpc');
    assert.match(block, new RegExp(`<dscp>${dscp}</dscp>`));
    assert.match(block, /<latency-test>true<\/latency-test>/);
    assert.doesNotMatch(block, /<throughput-test>/);
  }
  for (const change of [{ dscp: '64' },
    { bandwidth: '501' }, { frameSizes: '64' }, { duration: 'Custom', customDuration: '60' }])
    assert.ok(satXmlGeneratorConfig(Sat.generate({ ...input, ...change })).blocks.every(item => !item.includes('<test-profile>')));
});

test('SAT tagged and untagged nonzero DSCP profiles support every test-type combination', () => {
  const types = ['throughput', 'latency', 'frameloss', 'pdv'];
  for (const encapsulation of [{}, { vlan: '0', encapType: 'untagged' }]) {
    for (let mask = 1; mask < 16; mask++) {
      const selected = types.filter((_, index) => mask & (1 << index));
      const out = Sat.generate({ name: 'snlxmatrix', kpiProfileName: 'snlxkmatrix',
        dscp: '46', bandwidth: '500', frameSizes: '64,128,9000', testTypes: selected, ...encapsulation });
      const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<test-profile>'));
      assert.equal(parseXml(block).name, 'rpc');
      for (const type of types)
        assert.equal(block.includes(`<${type}-test>true</${type}-test>`), selected.includes(type));
    }
  }
});

test('SAT untagged in-service generator instance emits its tested edit', () => {
  const input = { name: 'snlxunt3', kpiProfileName: 'snlxkpi3', bandwidth: '1', frameSizes: '64', testTypes: ['throughput'], reflectorMac: '02:00:00:00:00:01', vlan: '0', encapType: 'untagged', generatorPort: '5', generatorFlowPoint: 'fp5_snlxunt3' };
  const out = Sat.generate(input);
  assert.deepEqual(out.errors, []);
  const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<test-instance>'));
  assert.equal(parseXml(block).name, 'rpc');
  assert.match(block, /<flow-point-id>fp5_snlxunt3<\/flow-point-id><profile>prof_snlxunt3<\/profile><untagged>true<\/untagged>/);
  assert.match(block, /separate edits are non-atomic/);
  const otherMode = satXmlGeneratorConfig(Sat.generate({ ...input, mode: 'out-of-service' }));
  assert.ok(otherMode.blocks.some(item => item.includes('sat test-instance') && !item.includes('<rpc')));
  const unsafe = satXmlGeneratorConfig(Sat.generate({ ...input, generatorFlowPoint: 'bad<xml' }));
  assert.ok(unsafe.blocks.every(item => !item.includes('<test-instance>')));
  assert.equal(satXmlGeneratorConfig(Sat.generate({ ...input, generatorPlatform: 'SAOS8' })).format, 'CLI');
});

test('tagged standard SAT profile maps Ethernet PDU and custom payload', () => {
  const input = { name: 'snlxeth', kpiProfileName: 'snlxketh', pduType: 'ethernet',
    customPayload: 'lab sample', reflectorMac: '02:00:00:00:00:02' };
  const profile = satXmlGeneratorConfig(Sat.generate(input)).blocks.find(block => block.includes('<test-profile>'));
  assert.ok(profile);
  assert.match(profile, /<pdu-type>ethernet<\/pdu-type>/);
  assert.ok(profile.includes(`<custom-payload>${Sat.encodePayload(input.customPayload)}</custom-payload>`));
  assert.equal(parseXml(profile).name, 'rpc');
  const empty = satXmlGeneratorConfig(Sat.generate({ ...input, customPayload: '' })).blocks
    .find(block => block.includes('<test-profile>'));
  assert.ok(empty);
  assert.doesNotMatch(empty, /<custom-payload>/);
  const udp = satXmlGeneratorConfig(Sat.generate({ ...input, pduType: 'udp-echo' })).blocks
    .find(block => block.includes('<test-profile>'));
  assert.match(udp, /<pdu-type>udp-echo<\/pdu-type>/);
});

test('untagged and QinQ SAT profiles map Ethernet PDU and custom or absent payload', () => {
  for (const encap of [{ encapType: 'untagged', vlan: '0' },
    { encapType: 'qinq', vlan: '301', sVlan: '302', frameSizes: '68,128,9000' }]) {
    const input = { name: 'snlxeth', kpiProfileName: 'snlxketh', pduType: 'ethernet',
      customPayload: 'lab sample', reflectorMac: '02:00:00:00:00:02', ...encap };
    const profile = satXmlGeneratorConfig(Sat.generate(input)).blocks.find(block => block.includes('<test-profile>'));
    assert.ok(profile);
    assert.match(profile, /<pdu-type>ethernet<\/pdu-type>/);
    assert.ok(profile.includes(`<custom-payload>${Sat.encodePayload(input.customPayload)}</custom-payload>`));
    assert.equal(parseXml(profile).name, 'rpc');
    const empty = satXmlGeneratorConfig(Sat.generate({ ...input, customPayload: '' })).blocks
      .find(block => block.includes('<test-profile>'));
    assert.ok(empty);
    assert.doesNotMatch(empty, /<custom-payload>/);
    const udp = satXmlGeneratorConfig(Sat.generate({ ...input, pduType: 'udp-echo' })).blocks
      .find(block => block.includes('<test-profile>'));
    assert.match(udp, /<pdu-type>udp-echo<\/pdu-type>/);
  }
});

test('RFC2544 and Y.1564 tagged suite profiles emit bounded representative rates', () => {
  for (const [benchmarkType, name, searches] of [['rfc2544', 'snlxsuiter', 7], ['y1564', 'snlxsuitey', 16]]) {
    const input = { name, benchmarkType, kpiProfileName: 'snlxsuitekpi', reflectorMac: '02:00:00:00:00:01' };
    const out = Sat.generate(input);
    const profile = satXmlGeneratorConfig(out).blocks.find(block => block.includes('<test-profile>'));
    assert.ok(profile);
    assert.match(profile, new RegExp(`<${benchmarkType}-suite>true</${benchmarkType}-suite>`));
    assert.match(profile, new RegExp(`<max-searches>${searches}</max-searches>`));
    assert.equal(profile.includes('<emix-sequence>y1564</emix-sequence>'), benchmarkType === 'y1564');
    assert.equal(parseXml(profile).name, 'rpc');
    const changed = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000' }));
    assert.ok(changed.blocks.some(block => block.includes('<bandwidth>1000</bandwidth>')));
    assert.ok(satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '100001' })).blocks
      .every(block => !block.includes('<test-profile>')));
  }
});

test('untagged RFC2544 and Y.1564 suites emit verified profiles without VLAN leaves', () => {
  const input = { name: 'snlxusuite', kpiProfileName: 'snlxuksuite', benchmarkType: 'rfc2544',
    encapType: 'untagged', vlan: '0', bandwidth: '500', generatorIp: '198.18.100.1',
    reflectorIp: '198.18.100.2', reflectorMac: '02:00:00:00:00:02' };
  const profile = satXmlGeneratorConfig(Sat.generate(input)).blocks.find(block => block.includes('<test-profile>'));
  assert.ok(profile);
  assert.match(profile, /<encap-type>untagged<\/encap-type>/);
  assert.match(profile, /<rfc2544-suite>true<\/rfc2544-suite>/);
  assert.doesNotMatch(profile, /<(?:c-vid|c-pcp|c-color|tpid)>/);
  assert.equal(parseXml(profile).name, 'rpc');
  const y1564 = satXmlGeneratorConfig(Sat.generate({ ...input, benchmarkType: 'y1564' })).blocks
    .find(block => block.includes('<test-profile>'));
  assert.match(y1564, /<encap-type>untagged<\/encap-type>/);
  assert.match(y1564, /<y1564-suite>true<\/y1564-suite>/);
  assert.match(y1564, /<emix-sequence>y1564<\/emix-sequence>/);
  assert.doesNotMatch(y1564, /<(?:c-vid|c-pcp|c-color|tpid)>/);
  const unsupported = satXmlGeneratorConfig(Sat.generate({ ...input, benchmarkType: 'y1564',
    encapType: 'qinq', vlan: '301', sVlan: '302' }));
  assert.ok(unsupported.blocks.every(block => !block.includes('<test-profile>')));
  const qinq = satXmlGeneratorConfig(Sat.generate({ ...input, benchmarkType: 'y1564',
    encapType: 'qinq', vlan: '301', sVlan: '302', emixSequence: 'y1564-qinq-v4' }))
    .blocks.find(block => block.includes('<test-profile>'));
  assert.match(qinq, /<encap-type>qinq<\/encap-type>/);
  assert.match(qinq, /<s-vid>302<\/s-vid>/);
  assert.match(qinq, /<emix-sequence>y1564-qinq-v4<\/emix-sequence>/);
  assert.equal(parseXml(qinq).name, 'rpc');
});

test('SAT generator reads and tested actions are separate and warn about limitations', () => {
  const out = Sat.generate({ name: 'snlxsat1' });
  const section = satXmlGeneratorOps(out, 'Operations', out.generatorOps);
  const reads = section.blocks.filter(block => block.includes('<sat-state'));
  assert.equal(reads.length, 2);
  for (const block of reads) {
    assert.match(block, /INCOMPLETE: partial SAT status and counters/);
    assert.match(block, /<test-instance-name>snlxsat1<\/test-instance-name>/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  assert.doesNotMatch(reads[0], /gen-test-session-throughput-results/);
  assert.match(reads[1], /gen-test-session-throughput-results/);
  for (const action of ['test-instance-connectivity-test', 'test-instance-start', 'test-instance-stop', 'test-instance-clear-statistics']) {
    const block = section.blocks.find(item => item.includes(`<${action} `));
    assert.ok(block, `${action} missing`);
    assert.match(block, /Inspect the returned status/);
    assert.match(block, /<test-instance-name>snlxsat1<\/test-instance-name>/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  assert.ok(section.blocks.some(block => block.includes('clear flow-points statistics') && !block.includes('<rpc')));
});

test('SAT reflector statistics read is scoped and retains legacy CLI', () => {
  const out = Sat.generate({ name: 'snlxsat1' });
  const section = satXmlReflectorOps(out);
  assert.equal(section.blocks.length, 1);
  assert.match(section.blocks[0], /partial reflector instance statistics/);
  assert.match(section.blocks[0], /<test-instance-statistics><test-instance-name>snlxsat1<\/test-instance-name>/);
  assert.equal(parseXml(section.blocks[0]).name, 'rpc');
  const legacy = satXmlReflectorOps(Sat.generate({ reflectorPlatform: 'SAOS8' }));
  assert.equal(legacy.format, 'CLI');
  assert.ok(!legacy.blocks[0].includes('<rpc'));
});

test('SAT outage stop is a separately generated operation', () => {
  const out = Sat.generate({ name: 'snlxsat1', benchmarkType: 'outage' });
  const stop = out.generatorOps.find(line => line.startsWith('sat stop'));
  assert.ok(stop);
  const section = satXmlGeneratorOps(out, 'Stop Outage manually before collecting statistics', [stop]);
  assert.match(section.blocks[0], /<test-instance-stop /);
  assert.match(section.blocks[0], /Inspect the returned status/);
  assert.equal(parseXml(section.blocks[0]).name, 'rpc');
});

test('SAT generator removal warns about global disable and orders object operations', () => {
  const out = Sat.generate({ name: 'snlxsat1', kpiProfileName: 'snlxkpi1' });
  const section = satXmlGeneratorRemoval(out);
  assert.equal(section.incomplete, true);
  assert.match(section.blocks[0], /global disabled affects all SAT tests/);
  assert.match(section.blocks[0], /<admin-state>disabled<\/admin-state>/);
  const rpc = section.blocks.slice(1);
  assert.equal(rpc.length, 6);
  assert.match(rpc[0], /<test-instance>.*<admin-state>disabled/s);
  assert.match(rpc[1], /<test-instance nc:operation="delete">/);
  assert.match(rpc[2], /<entity>.*<admin-state>disabled/s);
  assert.match(rpc[3], /<entity nc:operation="delete">/);
  assert.match(rpc[4], /<test-profile nc:operation="delete">/);
  assert.match(rpc[5], /<kpi-profile nc:operation="delete">/);
  rpc.forEach(block => {
    assert.match(block, /INCOMPLETE/);
    assert.equal(parseXml(block).name, 'rpc');
  });
  assert.match(rpc[5], /Profiles and EMIX sequences may be shared/);
});

test('SAT custom EMIX with a u frame has a bounded edit and ordered removal', () => {
  const out = Sat.generate({ name: 'snlxemix1', benchmarkType: 'y1564',
    emixSequence: 'Custom', customFrameMix: 'abcu', customEmixSize: '9000' });
  const edit = satXmlGeneratorConfig(out).blocks.find(block => block.includes('<emix-sequence>'));
  const removal = satXmlGeneratorRemoval(out).blocks.find(block => block.includes('<emix-sequence nc:operation='));
  assert.match(edit, /<sequence>abcu<\/sequence><u-frame-size>9000<\/u-frame-size>/);
  assert.match(removal, /EMIX sequences may be shared/);
  assert.equal(parseXml(edit).name, 'rpc');
  assert.equal(parseXml(removal).name, 'rpc');
  const noU = Sat.generate({ name: 'snlxemix1', benchmarkType: 'y1564',
    emixSequence: 'Custom', customFrameMix: 'abc' });
  const noUEdit = satXmlGeneratorConfig(noU).blocks.find(block => block.includes('<emix-sequence>'));
  assert.match(noUEdit, /<sequence>abc<\/sequence>/);
  assert.doesNotMatch(noUEdit, /<u-frame-size>/);
  assert.equal(parseXml(noUEdit).name, 'rpc');
  const defaultMix = Sat.generate({ name: 'snlxemix2', benchmarkType: 'y1564',
    emixSequence: 'Custom', customFrameMix: 'abceg' });
  const defaultEdit = satXmlGeneratorConfig(defaultMix).blocks.find(block => block.includes('<emix-sequence>'));
  assert.match(defaultEdit, /<name>emix_snlxemix2<\/name><sequence>abceg<\/sequence>/);
  assert.doesNotMatch(defaultEdit, /<u-frame-size>/);
  assert.equal(parseXml(defaultEdit).name, 'rpc');
  for (const mix of ['abcdefghabcdefgh', 'vwxvwxvwxvwxvwxv']) {
    const profile = Sat.generate({ name: 'snlxemix1', benchmarkType: 'y1564',
      emixSequence: 'Custom', customFrameMix: mix });
    const block = satXmlGeneratorConfig(profile).blocks.find(item => item.includes('<emix-sequence>'));
    assert.ok(block.includes(`<sequence>${mix}</sequence>`));
    assert.match(block, /representative sequences only/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const mix of ['abcdefghv', 'abcdefghabcdefgha']) {
    const other = Sat.generate({ name: 'snlxemix1', benchmarkType: 'y1564',
      emixSequence: 'Custom', customFrameMix: mix });
    assert.ok(satXmlGeneratorConfig(other).blocks.some(block => block.includes('sat emix-sequence') && !block.includes('<rpc')));
  }
});

test('SAT out-of-service generator entities emit tested configuration with disruption warnings', () => {
  for (const mode of ['out-of-service', 'evc-out-of-service']) {
    const out = Sat.generate({ name: 'snlxom1', generatorPort: '5', mode });
    assert.deepEqual(out.errors, []);
    const section = satXmlGeneratorConfig(out);
    const block = section.blocks.find(item => item.includes('<entity>'));
    assert.equal(parseXml(block).name, 'rpc');
    assert.ok(block.includes(`<role>generator</role><mode>${mode}</mode><admin-state>enabled</admin-state>`));
    assert.match(block, /configuration only.*disrupt customer traffic.*maintenance approval/);
    assert.equal(section.incomplete, true);
  }
});

test('SAT custom h-frame generator entity emits bounded tested-shape XML', () => {
  const input = { name: 'snlxh1', generatorPort: '5', benchmarkType: 'y1564', emixSequence: 'Custom', customFrameMix: 'au', customEmixSize: '1500' };
  for (const size of ['1500', '2000', '9000']) {
    const out = Sat.generate({ ...input, generatorHFrameSize: size });
    const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<entity>'));
    assert.equal(parseXml(block).name, 'rpc');
    assert.match(block, new RegExp(`<generator-h-frame-size>${size}</generator-h-frame-size>`));
    assert.match(block, /only 1500 and 9000 tested.*path MTUs.*non-atomic/);
  }
  for (const change of [{ generatorHFrameSize: '1499' }, { generatorHFrameSize: '9001' }, { generatorHFrameSize: '1500', mode: 'out-of-service' }]) {
    const section = satXmlGeneratorConfig(Sat.generate({ ...input, ...change }));
    assert.ok(section.blocks.some(block => block.includes('sat entity') && !block.includes('<rpc')));
  }
});

test('SAT reflector emits tested edits and ordered removals with mixed legacy support', () => {
  const out = Sat.generate({ name: 'snlxrf1', reflectorPort: '5', reflectorFlowPoint: 'fp5_snlxip1' });
  const create = satXmlReflectorConfig(out);
  assert.match(create.blocks[0], /global enabled affects all SAT tests/);
  const rpc = create.blocks.slice(1);
  assert.equal(rpc.length, 2);
  assert.match(rpc[0], /<role>reflector<\/role>/);
  assert.match(rpc[1], /<test-instance>/);
  const removal = satXmlReflectorRemoval(out);
  assert.equal(removal.blocks.length, 5);
  assert.match(removal.blocks[0], /global disabled affects all SAT tests/);
  removal.blocks.slice(1).forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const legacy = Sat.generate({ generatorPlatform: 'SAOS8', reflectorPlatform: 'SAOS8' });
  assert.equal(satXmlReflectorConfig(legacy).format, 'CLI');
  assert.equal(satXmlReflectorRemoval(legacy).format, 'CLI');
  for (const change of [{ thirdParty: true }, { reflectionLevel: 'l2-only' }]) {
    const section = satXmlReflectorConfig(Sat.generate({ ...out.input, ...change }));
    assert.ok(section.blocks.some(block => block.includes('sat entity') && !block.includes('<rpc')));
  }
});

test('SAT out-of-service reflector entities emit tested configuration only', () => {
  for (const mode of ['out-of-service', 'evc-out-of-service']) {
    const input = { name: 'snlxrm1', reflectorPort: '5', mode };
    const out = Sat.generate(input);
    assert.deepEqual(out.errors, []);
    const section = satXmlReflectorConfig(out);
    const block = section.blocks.find(item => item.includes('<entity>'));
    assert.equal(parseXml(block).name, 'rpc');
    assert.ok(block.includes(`<reflector-mac-validation>true</reflector-mac-validation><mode>${mode}</mode>`));
    assert.match(block, /configuration only.*disrupt customer traffic.*maintenance approval/);
    for (const change of [{ thirdParty: true }, { reflectionLevel: 'l2-only' }, { macValidation: false }]) {
      const other = satXmlReflectorConfig(Sat.generate({ ...input, ...change }));
      assert.ok(other.blocks.some(item => item.includes('sat entity') && !item.includes('<rpc')));
    }
  }
});

test('the verified EVC shape emits separate service and default SOAM drafts', () => {
  const input = Evc.defaults();
  input.right.role = 'ENNI';
  input.right.vlan = '200';
  const output = Evc.generate(input);
  const section = evcXmlConfig(output);
  assert.equal(section.blocks.length, 4);
  for (const [index, block] of section.blocks.entries()) {
    assert.equal(parseXml(block).name, 'rpc');
    assert.match(block, new RegExp(`message-id="${index + 1}"`));
  }
  for (const block of section.blocks.slice(0, 2)) {
    assert.match(block, /Shared classifier.*existing classifier fails/);
    assert.match(block, /skip this RPC only if the existing object is compatible/);
    assert.match(block, /<classifier\b/);
    assert.doesNotMatch(block, /<fds\b|<fps\b/);
    assert.match(block, /<classifier\b[^>]*nc:operation="create"/);
    const netconf = 'urn:ietf:params:xml:ns:netconf:base:1.0';
    const classifierNs = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
    const classifier = parseXml(block).child('edit-config', netconf).child('config', netconf)
      .child('classifiers', classifierNs).child('classifier', classifierNs);
    assert.ok(classifier.attributes.some(attribute => attribute.name === 'operation'
      && attribute.ns === netconf && attribute.value === 'create'));
  }
  assert.match(section.blocks[2], /create-only draft for 3984 UNI-ENNI/);
  assert.match(section.blocks[2], /Requires all classifiers to exist and be compatible/);
  assert.match(section.blocks[2], /<fds\b/);
  assert.match(section.blocks[2], /<fps\b/);
  assert.doesNotMatch(section.blocks[2], /<classifiers\b/);
  assert.match(section.blocks[2], /<fd\b[^>]*nc:operation="create"/);
  assert.equal((section.blocks[2].match(/<fp\b[^>]*nc:operation="create"/g) || []).length, 2);
  assert.match(section.blocks[3], /create-only SOAM association tested on 3984/);
  assert.match(section.blocks[3], /delay-measurement-config/);
  assert.match(section.blocks[3], /loss-measurement-config/);
  assert.equal(section.incomplete, true);
});

test('3984 tagged default SOAM without measurements emits a separate create RPC', () => {
  const input = {
    serviceName: 'snlxsoa1', left: { port: '5', vlan: '3276' },
    right: { port: '6', vlan: '3277', role: 'ENNI' },
    cfm: { dmm: false, slm: false },
  };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 4);
  assert.match(blocks[3], /create-only SOAM association tested on 3984/);
  assert.match(blocks[3], /<maintenance-association[^>]*nc:operation="create"/);
  assert.equal(parseXml(blocks[3]).name, 'rpc');
  for (const change of [{ direction: 'Down' }, { localMep: '3' },
    { hwAccel: true }, { md: 'md4' }, { tagged: false }]) {
    const changed = evcXmlConfig(Evc.generate({ ...input, cfm: { ...input.cfm, ...change } })).blocks.slice(3);
    assert.ok(changed.length && changed.every(block => !block.includes('<rpc')));
  }
  const custom = evcXmlConfig(Evc.generate({ ...input,
    cfm: { dmm: true, slm: true, dmmInterval: '10ms' } })).blocks.slice(3);
  assert.ok(custom.length && custom.every(block => !block.includes('<rpc')));
});

test('3984 ENNI-left services emit tested default SOAM separately', () => {
  for (const rightRole of ['UNI', 'ENNI']) {
    for (const measured of [true, false]) {
      const input = {
        serviceName: 'snlxsoen1', fdSvlan: '83',
        left: { port: '5', role: 'ENNI', vlan: '3350' },
        right: { port: '6', role: rightRole, vlan: '3351' },
        cfm: { enabled: true, dmm: measured, slm: measured },
      };
      const blocks = evcXmlConfig(Evc.generate(input)).blocks;
      assert.equal(blocks.length, 4);
      assert.match(blocks[2], new RegExp(`create-only draft for 3984 ENNI-${rightRole}`));
      assert.doesNotMatch(blocks[2], /<maintenance-domain/);
      assert.equal(parseXml(blocks[3]).name, 'rpc');
      assert.match(blocks[3], /<interface>fp5_snlxsoen1<\/interface>/);
      assert.equal(blocks[3].includes('delay-measurement-config'), measured);
      assert.equal(blocks[3].includes('loss-measurement-config'), measured);
      const partial = evcXmlConfig(Evc.generate({ ...input, cfm: { ...input.cfm, dmm: true, slm: false, dmmInterval: '10ms' } })).blocks.slice(3);
      assert.ok(partial.length && partial.every(block => !block.includes('<rpc')));
    }
  }
});

test('3984 UNI/ENNI SOAM emits either default DMM or default SLM individually', () => {
  for (const [leftRole, rightRole] of [['UNI', 'UNI'], ['UNI', 'ENNI'], ['ENNI', 'UNI'], ['ENNI', 'ENNI']]) {
    for (const selected of ['dmm', 'slm']) {
      const input = {
        serviceName: 'snlxsm01', fdSvlan: '83',
        left: { port: '5', role: leftRole, vlan: '3370' },
        right: { port: '6', role: rightRole, vlan: leftRole === 'UNI' && rightRole === 'UNI' ? '3370' : '3371' },
        cfm: { enabled: true, dmm: selected === 'dmm', slm: selected === 'slm' },
      };
      const blocks = evcXmlConfig(Evc.generate(input)).blocks;
      const soam = blocks.at(-1);
      assert.equal(parseXml(soam).name, 'rpc');
      assert.equal(soam.includes('delay-measurement-config'), selected === 'dmm');
      assert.equal(soam.includes('loss-measurement-config'), selected === 'slm');
      assert.match(soam, /Existing associations fail; forwarding, measurement results and other options are unverified/);
    }
  }
});

test('3984 DMM-only SOAM emits the tested 100 ms message period', () => {
  const input = {
    serviceName: 'snlxdtm01', fdSvlan: '83',
    left: { port: '5', role: 'UNI', vlan: '3390' },
    right: { port: '6', role: 'ENNI', vlan: '3391' },
    cfm: { enabled: true, dmm: true, slm: false, dmmInterval: '100ms' },
  };
  const block = evcXmlConfig(Evc.generate(input)).blocks.at(-1);
  assert.equal(parseXml(block).name, 'rpc');
  assert.match(block, /DMM 100 ms message period was tested/);
  assert.match(block, /<message-period>100<\/message-period>/);
  const tenSecondInput = {
    serviceName: 'snlxdmm10s', fdSvlan: '3290',
    left: { port: '5', role: 'UNI', vlan: '3290' },
    right: { port: '6', role: 'UNI', vlan: '3290' },
    cfm: { enabled: true, dmm: true, slm: false, dmmInterval: '10s' },
  };
  const tenSecondBlock = evcXmlConfig(Evc.generate(tenSecondInput)).blocks.at(-1);
  assert.equal(parseXml(tenSecondBlock).name, 'rpc');
  assert.match(tenSecondBlock, /DMM 10-second message period \(10000 ms\) was tested on 3984 UNI\/ENNI VPLS shapes/);
  assert.match(tenSecondBlock, /<message-period>10000<\/message-period>/);
  assert.doesNotMatch(tenSecondBlock, /<loss-measurement-config/);
  for (const [leftRole, rightRole] of [['UNI', 'ENNI'], ['ENNI', 'UNI'], ['ENNI', 'ENNI']]) {
    const changed = { ...tenSecondInput,
      left: { ...tenSecondInput.left, role: leftRole },
      right: { ...tenSecondInput.right, role: rightRole, vlan: '3291' } };
    const block = evcXmlConfig(Evc.generate(changed)).blocks.at(-1);
    assert.equal(parseXml(block).name, 'rpc');
    assert.match(block, /<message-period>10000<\/message-period>/);
    assert.doesNotMatch(block, /<loss-measurement-config/);
    const combined = evcXmlConfig(Evc.generate({ ...changed,
      cfm: { ...changed.cfm, slm: true } })).blocks.slice(3);
    assert.ok(combined.length && combined.every(item => !item.includes('<rpc')));
  }
  for (const dmmInterval of ['10ms', '3.33ms']) {
    const unsupported = evcXmlConfig(Evc.generate({ ...input,
      cfm: { ...input.cfm, dmmInterval } })).blocks.at(-1);
    assert.ok(!unsupported.includes('<rpc'));
  }
});

test('3984 static remote MEP emits only the tested association shape', () => {
  const input = {
    serviceName: 'snlxsoa1', left: { port: '5', vlan: '3276' },
    right: { port: '6', vlan: '3277', role: 'ENNI' },
    cfm: { dmm: false, slm: false, staticRemoteMac: '02:00:00:00:00:01' },
  };
  const block = evcXmlConfig(Evc.generate(input)).blocks[3];
  assert.equal(parseXml(block).name, 'rpc');
  assert.match(block, /Static remote MEP configuration was tested with one MAC address/);
  assert.match(block, /<remote-mep-config[^>]*><mep-id>1<\/mep-id><mac-address>02:00:00:00:00:01<\/mac-address><admin-state>enable<\/admin-state><\/remote-mep-config>/);
  for (const change of [{ remoteMep: '3' }, { staticRemoteAdmin: 'disable' }, { dmm: true, slm: true },
    { staticRemoteMac: 'not-a-mac' }]) {
    const blocks = evcXmlConfig(Evc.generate({ ...input, cfm: { ...input.cfm, ...change } })).blocks.slice(3);
    assert.ok(blocks.length && blocks.every(item => !item.includes('<rpc')));
  }
});

test('unverified EVC shapes and advanced options do not receive executable create drafts', () => {
  const input = Evc.defaults();
  input.cfm.enabled = false;
  input.left.role = 'ENNI';
  input.right.role = 'ENNI';
  assert.ok(evcXmlConfig(Evc.generate(input)).blocks.every(block => !block.includes('<rpc')));
  input.left.role = 'UNI';
  input.right.role = 'ENNI';
  input.right.vlan = '200';
  input.emitMtu = true;
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.ok(blocks.some(block => block.includes('<mtu>9800</mtu>')));
  assert.ok(blocks.some(block => block.includes('NETCONF equivalent not verified')));
});

test('3984 UNI-UNI VPLS with MTU 2000 emits separate warned port and service edits', () => {
  const input = { serviceName: 'snlxmtu', emitMtu: true,
    left: { port: '5', vlan: '3360', mtu: '2000' },
    right: { port: '6', vlan: '3360', mtu: '2000' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  const edits = blocks.filter(block => block.includes('<rpc'));
  assert.equal(edits.length, 4);
  for (const [index, port] of ['5', '6'].entries()) {
    assert.match(edits[index], /shared logical-port MTU merge.*affect every service/);
    assert.match(edits[index], new RegExp(`<name>${port}</name><mtu>2000</mtu>`));
    assert.equal(parseXml(edits[index]).name, 'rpc');
  }
  assert.match(edits[2], /Shared classifier/);
  assert.match(edits[3], /create-only draft for 3984 UNI-UNI/);
  edits.forEach((block, index) => assert.equal(parseXml(block).attributes.find(a => a.name === 'message-id')?.value, String(index + 1)));
  const changed = Evc.generate({ ...input, left: { ...input.left, mtu: '2001' } });
  assert.ok(evcXmlConfig(changed).blocks.some(block => block.includes('<mtu>2001</mtu>')));
  const cfm = Evc.generate({ ...input, cfm: { enabled: true } });
  assert.ok(evcXmlConfig(cfm).blocks.some(block => block.includes('NETCONF equivalent not verified')));
  const otherPlatform = Evc.generate({ ...input, device: Evc.DEVICE_392X });
  const otherBlocks = evcXmlConfig(otherPlatform).blocks;
  assert.equal(otherBlocks.filter(block => block.includes('<mtu>2000</mtu>')).length, 2);
  assert.ok(otherBlocks.some(block => block.includes('NETCONF equivalent not verified')));
});

test('3984 same-VLAN UNI-UNI emits the tested create-only draft', () => {
  const out = Evc.generate({ serviceName: 'snlxevc1', left: { port: '5', vlan: '3280' },
    right: { port: '6', vlan: '3280' }, cfm: { enabled: false } });
  const blocks = evcXmlConfig(out).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /Shared classifier/);
  assert.match(blocks[1], /create-only draft for 3984 UNI-UNI/);
  assert.equal(parseXml(blocks[0]).name, 'rpc');
  const withSoam = evcXmlConfig(Evc.generate({ ...out.input,
    cfm: { ...out.input.cfm, enabled: true } })).blocks;
  assert.equal(withSoam.length, 3);
  assert.match(withSoam[2], /create-only SOAM association tested on 3984/);
  assert.match(withSoam[2], /delay-measurement-config/);
  assert.equal(parseXml(withSoam[2]).name, 'rpc');
  const mismatched = Evc.generate({ ...out.input, right: { ...out.input.right, vlan: '3281' } });
  assert.ok(evcXmlConfig(mismatched).blocks.every(block => !block.includes('<rpc')));
});

test('3984 single-VLAN UNI-UNI L2CP emits classifier and service operations', () => {
  const input = { serviceName: 'snlxl2cp', l2cpProfile: 'snlxprofile',
    left: { port: '4', vlan: '3954', l2cp: true },
    right: { port: '3', vlan: '3954' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[1], /<name>CLASSIFIER_L2cp<\/name>.*<l2cp-exclude-priority-tagged>false/);
  assert.match(blocks[2], /<l2cp-profile>snlxprofile<\/l2cp-profile>/);
  assert.match(blocks[2], /<classifier-list>CLASSIFIER_3954<\/classifier-list><classifier-list>CLASSIFIER_L2cp<\/classifier-list>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  for (const [left, right] of [[false, true], [true, true]]) {
    const output = evcXmlConfig(Evc.generate({ ...input,
      left: { ...input.left, l2cp: left }, right: { ...input.right, l2cp: right } })).blocks;
    assert.equal(output.length, 3);
    assert.equal((output[2].match(/<classifier-list>CLASSIFIER_L2cp<\/classifier-list>/g) || []).length,
      Number(left) + Number(right));
  }
  for (const change of [
    { device: Evc.DEVICE_392X },
    { serviceType: 'ELINE' },
    { cfm: { enabled: true } },
    { left: { ...input.left, vlan: '3954-3956' }, right: { ...input.right, vlan: '3954-3956' } },
    { left: { ...input.left, frameToCos: 'custom_map' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.some(block =>
    block.includes('NETCONF equivalent not verified')));
});

test('3984 single-VLAN UNI-UNI PFG and meter composition emits service XML', () => {
  const input = { serviceName: 'snlxqos',
    left: { port: '4', vlan: '3953', meter: 'snlxmeter', pfg: 'root' },
    right: { port: '3', vlan: '3953', pfg: 'leaf' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[1], /<pfg-profile>default-pfg-profile<\/pfg-profile>/);
  assert.match(blocks[1], /<meter-profile>snlxmeter<\/meter-profile><pfg-group>root<\/pfg-group>/);
  assert.match(blocks[1], /<pfg-group>leaf<\/pfg-group>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const meterOnly = Evc.generate({ ...input, left: { ...input.left, pfg: '(disabled)' },
    right: { ...input.right, pfg: '(disabled)' } });
  assert.match(evcXmlConfig(meterOnly).blocks[1], /<meter-profile>snlxmeter<\/meter-profile>/);
  for (const change of [
    { device: Evc.DEVICE_392X },
    { serviceType: 'ELINE' },
    { cfm: { enabled: true } },
    { left: { ...input.left, fixedCos: '3' } },
    { left: { ...input.left, vlan: '3953-3955' }, right: { ...input.right, vlan: '3953-3955' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.some(block =>
    block.includes('NETCONF equivalent not verified')));
});

test('3984 single-VLAN UNI-UNI combines L2CP, meter and PFG XML', () => {
  const out = Evc.generate({ serviceName: 'snlxqos', l2cpProfile: 'snlxprofile',
    left: { port: '4', vlan: '3953', meter: 'snlxmeter', pfg: 'root', l2cp: true },
    right: { port: '3', vlan: '3953', pfg: 'leaf' }, cfm: { enabled: false } });
  const blocks = evcXmlConfig(out).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[1], /<name>CLASSIFIER_L2cp<\/name>/);
  assert.match(blocks[2], /<l2cp-profile>snlxprofile<\/l2cp-profile><pfg-profile>default-pfg-profile<\/pfg-profile>/);
  assert.match(blocks[2], /<meter-profile>snlxmeter<\/meter-profile><pfg-group>root<\/pfg-group>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
});

test('3926 UNI–ENNI VPWS emits distinct classifiers and service transforms', () => {
  const input = { device: Evc.DEVICE_392X, serviceName: 'snlxvenni', serviceType: 'ELINE',
    left: { port: '4', vlan: '3951' }, right: { port: '3', vlan: '3952', role: 'ENNI' },
    cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[2], /<mode>vpws<\/mode>/);
  assert.match(blocks[2], /<ingress-name>ingressPush83<\/ingress-name>/);
  assert.match(blocks[2], /<egress-name>egressStamp3952<\/egress-name>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const reversed = evcXmlConfig(Evc.generate({ ...input,
    left: { ...input.left, role: 'ENNI' }, right: { ...input.right, role: 'UNI' } })).blocks;
  assert.equal(reversed.length, 3);
  assert.ok(reversed.every(block => block.includes('<rpc')));
  const enni = evcXmlConfig(Evc.generate({ ...input, left: { ...input.left, role: 'ENNI' } })).blocks;
  assert.equal(enni.length, 3);
  assert.ok(enni.every(block => block.includes('<rpc')));
  for (const change of [
    { cfm: { enabled: true } },
    { right: { ...input.right, vlan: '3951' } },
    { right: { ...input.right, egressTpid: 'tpid-88a8' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.some(block =>
    block.includes('NETCONF equivalent not verified')));
});

test('3984 UNI-UNI VPLS emits a single shared VLAN-range create draft', () => {
  const input = { serviceName: 'snlxrange', left: { port: '5', vlan: '3290-3292' },
    right: { port: '6', vlan: '3290-3292' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /<vlan-id>3290<\/vlan-id><vlan-id-max>3292<\/vlan-id-max>/);
  assert.equal(parseXml(blocks[0]).name, 'rpc');
  for (const changed of [
    { ...input, serviceType: 'ELINE' },
    { ...input, right: { ...input.right, vlan: '3291-3293' } },
  ]) assert.ok(evcXmlConfig(Evc.generate(changed)).blocks.every(block => !block.includes('<rpc')));
  const withSoam = evcXmlConfig(Evc.generate({ ...input, cfm: { enabled: true } })).blocks;
  assert.ok(withSoam.slice(2).length && withSoam.slice(2).every(block => !block.includes('<rpc')));
});

test('3984 UNI-UNI VPLS emits tested shared range plus single-tag classifiers', () => {
  const input = { serviceName: 'snlxmulti', left: { port: '5', vlan: '3360-3362,3365' },
    right: { port: '6', vlan: '3360-3362,3365' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /<vlan-id>3360<\/vlan-id><vlan-id-max>3362<\/vlan-id-max>/);
  assert.match(blocks[1], /<vlan-id>3365<\/vlan-id>/);
  assert.match(blocks[2], /<classifier-list>CLASSIFIER_3360-3362<\/classifier-list><classifier-list>CLASSIFIER_3365<\/classifier-list>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  for (const change of [
    { serviceType: 'ELINE' },
    { right: { ...input.right, vlan: '3360-3362,3366' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 UNI-UNI VPLS emits tested two shared VLAN-range classifiers', () => {
  const input = { serviceName: 'snlxmulti', left: { port: '5', vlan: '3360-3362,3365-3367' },
    right: { port: '6', vlan: '3360-3362,3365-3367' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /<vlan-id>3360<\/vlan-id><vlan-id-max>3362<\/vlan-id-max>/);
  assert.match(blocks[1], /<vlan-id>3365<\/vlan-id><vlan-id-max>3367<\/vlan-id-max>/);
  assert.match(blocks[2], /<classifier-list>CLASSIFIER_3360-3362<\/classifier-list><classifier-list>CLASSIFIER_3365-3367<\/classifier-list>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  for (const change of [
    { serviceType: 'ELINE' },
    { right: { ...input.right, vlan: '3360-3362,3365-3368' } },
    { left: { ...input.left, vlan: '3360-3362,3365-3367,3370-3372' },
      right: { ...input.right, vlan: '3360-3362,3365-3367,3370-3372' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 UNI-UNI VPLS emits tested two shared single-VLAN classifiers', () => {
  const input = { serviceName: 'snlxmulti', left: { port: '5', vlan: '3360,3365' },
    right: { port: '6', vlan: '3360,3365' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /<vlan-id>3360<\/vlan-id>/);
  assert.match(blocks[1], /<vlan-id>3365<\/vlan-id>/);
  assert.match(blocks[2], /<classifier-list>CLASSIFIER_3360<\/classifier-list><classifier-list>CLASSIFIER_3365<\/classifier-list>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  for (const change of [
    { serviceType: 'ELINE' },
    { right: { ...input.right, vlan: '3360,3366' } },
    { left: { ...input.left, vlan: '3360,3365,3367' }, right: { ...input.right, vlan: '3360,3365,3367' } },
  ]) assert.ok(evcXmlConfig(Evc.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 ENNI-UNI emits the verified reversed endpoint create draft', () => {
  const out = Evc.generate({ serviceName: 'snlxevc2', left: { port: '5', vlan: '3282', role: 'ENNI' },
    right: { port: '6', vlan: '3283', role: 'UNI' }, cfm: { enabled: false } });
  const blocks = evcXmlConfig(out).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[2], /create-only draft for 3984 ENNI-UNI/);
  assert.match(blocks[2], /<ingress-name>ingressPop<\/ingress-name>/);
  assert.match(blocks[2], /<push-vid>3282<\/push-vid>/);
  assert.equal(parseXml(blocks[2]).name, 'rpc');
  const changed = Evc.generate({ ...out.input, emitMtu: true });
  const changedBlocks = evcXmlConfig(changed).blocks;
  assert.ok(changedBlocks.some(block => block.includes('NETCONF equivalent not verified')));
  assert.ok(changedBlocks.filter(block => block.includes('<rpc')).every(block => block.includes('<logical-ports')));
  const tpid = Evc.generate({ ...out.input, left: { ...out.input.left, egressTpid: 'tpid-88a8' } });
  assert.ok(evcXmlConfig(tpid).blocks.every(block => !block.includes('<rpc')));
  const multiple = Evc.generate({ ...out.input, left: { ...out.input.left, vlan: '3282,3284' } });
  assert.ok(evcXmlConfig(multiple).blocks.every(block => !block.includes('<rpc')));
});

test('3984 distinct single-tag ENNI-ENNI emits the verified separate create edits', () => {
  const input = { serviceName: 'snlx398ennienni',
    left: { port: '5', role: 'ENNI', vlan: '3342' },
    right: { port: '6', role: 'ENNI', vlan: '3343' }, cfm: { enabled: false } };
  const out = Evc.generate(input);
  const blocks = evcXmlConfig(out).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /Shared classifier/);
  assert.match(blocks[1], /Shared classifier/);
  assert.match(blocks[2], /create-only draft for 3984 ENNI-ENNI/);
  assert.equal((blocks[2].match(/<pop-type\/>/g) || []).length, 2);
  assert.equal((blocks[2].match(/<push-tpid>tpid-8100<\/push-tpid>/g) || []).length, 2);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const nc = 'urn:ietf:params:xml:ns:netconf:base:1.0';
  const draft = parseXml(buildEvcCreateDraft(buildEvcIntent(out)).xml);
  const service = parseXml(blocks[2]).child('edit-config', nc).child('config', nc);
  assert.deepEqual(service.elements.map(element => element.toString()),
    draft.elements.filter(element => element.name !== 'classifiers').map(element => element.toString()));
  for (const changed of [
    { ...input, serviceType: 'ELINE' },
    { ...input, right: { ...input.right, vlan: '3342' } },
    { ...input, right: { ...input.right, egressTpid: 'tpid-88a8' } },
    { ...input, left: { ...input.left, vlan: '3342-3344' } },
    { ...input, emitMtu: true },
  ]) {
    const changedBlocks = evcXmlConfig(Evc.generate(changed)).blocks;
    assert.ok(changedBlocks.some(block => block.includes('NETCONF equivalent not verified')));
    assert.ok(changedBlocks.filter(block => block.includes('<rpc'))
      .every(block => changed.emitMtu && block.includes('<logical-ports')));
  }
});

test('3984 same-VLAN UNI-UNI VPWS emits a create draft without assuming SOAM support', () => {
  const input = { serviceName: 'snlxevc3', serviceType: 'ELINE', left: { port: '5', vlan: '3284' },
    right: { port: '6', vlan: '3284' }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[1], /<mode>vpws<\/mode>/);
  assert.equal(parseXml(blocks[1]).name, 'rpc');
  const withSoam = evcXmlConfig(Evc.generate({ ...input, cfm: { enabled: true } })).blocks;
  assert.match(withSoam[1], /<mode>vpws<\/mode>/);
  assert.ok(withSoam.slice(2).length && withSoam.slice(2).every(block => !block.includes('<rpc')));
  const multiple = Evc.generate({ ...input, left: { ...input.left, vlan: '3284,3286' },
    right: { ...input.right, vlan: '3284,3286' } });
  assert.ok(evcXmlConfig(multiple).blocks.every(block => !block.includes('<rpc')));
  const reversed = Evc.generate({ ...input, left: { ...input.left, role: 'ENNI' } });
  assert.ok(evcXmlConfig(reversed).blocks.every(block => !block.includes('<rpc')));
});

test('3984 untagged UNI-UNI VPLS emits the tested classifier and warns it can be shared', () => {
  const input = { serviceName: 'snlxevc4', left: { port: '5', untagged: true },
    right: { port: '6', untagged: true }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /Shared classifier/);
  assert.match(blocks[0], /<untagged-exclude-priority-tagged>true<\/untagged-exclude-priority-tagged>/);
  assert.equal(parseXml(blocks[0]).name, 'rpc');
  const vpws = Evc.generate({ ...input, serviceType: 'ELINE' });
  assert.ok(evcXmlConfig(vpws).blocks.every(block => !block.includes('<rpc')));
  const withSoam = evcXmlConfig(Evc.generate({ ...input, cfm: { enabled: true } })).blocks;
  assert.ok(withSoam.slice(2).length && withSoam.slice(2).every(block => !block.includes('<rpc')));
});

test('3984 all-tags UNI-UNI VPLS and VPWS emit the tested split creates', () => {
  const input = { serviceName: 'snlxallsvc', left: { port: '5', allTags: true },
    right: { port: '6', allTags: true }, cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /Shared classifier.*existing classifier fails/);
  assert.match(blocks[0], /<name>CLASSIFIER_4097<\/name>.*<vtags><tag>1<\/tag><\/vtags>/);
  assert.match(blocks[1], /create-only draft for 3984 UNI-UNI/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
  const vpws = evcXmlConfig(Evc.generate({ ...input, serviceType: 'ELINE' })).blocks;
  assert.equal(vpws.length, 2);
  assert.match(vpws[1], /<mode>vpws<\/mode>/);
  for (const change of [
    { left: { ...input.left, l2cp: true } },
    { device: Evc.DEVICE_392X },
  ]) {
    const changed = evcXmlConfig(Evc.generate({ ...input, ...change })).blocks;
    assert.ok(changed.every(block => !block.includes('<rpc')));
  }
});

test('EVC verification provides a scoped partial configuration read, not grep', () => {
  const out = Evc.generate({ serviceName: 'tony123', left: { port: '1' },
    right: { port: '4' }, cfm: { enabled: false } });
  const [block] = evcXmlVerification(out).blocks;
  assert.match(block, /not a grep equivalent.*omits CFM, classifiers/);
  assert.match(block, /Missing generated names do not prove/);
  assert.match(block, /<fd><name>tony123<\/name><\/fd>/);
  assert.match(block, /<fp><name>fp1_tony123<\/name><\/fp>/);
  assert.match(block, /<fp><name>fp4_tony123<\/name><\/fp>/);
  assert.equal(parseXml(block).name, 'rpc');
  const unsafe = Evc.generate({ serviceName: 'bad<xml>', cfm: { enabled: false } });
  assert.ok(!evcXmlVerification(unsafe).blocks[0].includes('<rpc'));
});

test('3926 UNI-UNI emits the limited create draft', () => {
  const input = Evc.defaults();
  input.device = Evc.DEVICE_392X;
  input.cfm.enabled = false;
  const section = evcXmlConfig(Evc.generate(input));
  assert.match(section.blocks.at(-1), /create-only draft for 3926 UNI-UNI/);
  section.blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
});

test('3926 single-tag UNI-UNI VPWS emits the verified ordered service edits', () => {
  const input = { device: Evc.DEVICE_392X, serviceName: 'snlxvpws', serviceType: 'ELINE',
    left: { port: '4', vlan: '3959' }, right: { port: '3', vlan: '3959' },
    cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /<classifiers /);
  assert.match(blocks[1], /<mode>vpws<\/mode>/);
  blocks.forEach(block => assert.equal(parseXml(block).name, 'rpc'));
});

test('3926 single-tag SOAM emits the tested measurement combinations', () => {
  const input = { device: Evc.DEVICE_392X, serviceName: 'snlxsoam',
    left: { port: '4', vlan: '3955' }, right: { port: '3', vlan: '3955' },
    cfm: { enabled: true, mdId: 'snlxmd', mdLevel: '3' } };
  for (const [left, right] of [['UNI', 'UNI'], ['UNI', 'ENNI'], ['ENNI', 'UNI'], ['ENNI', 'ENNI']]) {
    for (const [dmm, slm] of [[false, false], [true, false], [false, true], [true, true]]) {
      const blocks = evcXmlConfig(Evc.generate({ ...input,
        left: { ...input.left, role: left },
        right: { ...input.right, role: right, vlan: left === 'UNI' && right === 'UNI' ? '3955' : '3956' },
        cfm: { ...input.cfm, dmm, slm } })).blocks;
      const soam = blocks.at(-1);
      assert.match(soam, /create-only SOAM association tested on 3926v2/);
      assert.equal(parseXml(soam).name, 'rpc');
      assert.equal(soam.includes('delay-measurement-config'), dmm);
      assert.equal(soam.includes('loss-measurement-config'), slm);
    }
  }
  const advanced = evcXmlConfig(Evc.generate({ ...input,
    cfm: { ...input.cfm, dmm: true, slm: false, dmmInterval: '10s' } })).blocks;
  assert.ok(advanced.some(block => block.includes('NETCONF equivalent not verified')));
});

test('3926 single-tag ENNI shapes emit separate verified classifier and service edits', () => {
  const nc = 'urn:ietf:params:xml:ns:netconf:base:1.0';
  const cls = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
  for (const [leftRole, rightRole] of [['ENNI', 'UNI'], ['UNI', 'ENNI'], ['ENNI', 'ENNI']]) {
    const input = { device: Evc.DEVICE_392X, serviceName: 'snlxenni', fdSvlan: '3300',
      left: { port: '1', role: leftRole, vlan: '3330' },
      right: { port: '4', role: rightRole, vlan: '3331' }, cfm: { enabled: false } };
    const out = Evc.generate(input);
    const blocks = evcXmlConfig(out).blocks;
    const draft = parseXml(buildEvcCreateDraft(buildEvcIntent(out)).xml);
    const classifiers = draft.child('classifiers', cls).childrenNamed('classifier', cls);
    assert.equal(blocks.length, 3);
    blocks.slice(0, 2).forEach((block, index) => {
      const config = parseXml(block).child('edit-config', nc).child('config', nc);
      assert.equal(config.child('classifiers', cls).child('classifier', cls).toString(),
        classifiers[index].toString());
    });
    const service = parseXml(blocks[2]).child('edit-config', nc).child('config', nc);
    assert.deepEqual(service.elements.map(element => element.toString()),
      draft.elements.filter(element => element.name !== 'classifiers').map(element => element.toString()));
    assert.match(blocks[2], new RegExp(`create-only draft for 3926 ${leftRole}-${rightRole}`));
    for (const changed of [
      { ...input, emitMtu: true },
      { ...input, left: { ...input.left, vlan: '3300' } },
      { ...input, left: { ...input.left, egressTpid: 'tpid-88a8', role: 'ENNI' } },
      { ...input, left: { ...input.left, vlan: '3330-3332' } },
    ]) {
      const changedBlocks = evcXmlConfig(Evc.generate(changed)).blocks;
      assert.ok(changedBlocks.some(block => block.includes('NETCONF equivalent not verified')));
      assert.ok(changedBlocks.filter(block => block.includes('<rpc'))
        .every(block => changed.emitMtu && block.includes('<logical-ports')));
    }
  }
});

test('EVC removal emits the removal edits in order, each with its own warning', () => {
  for (const device of [Evc.DEVICE_OTHER, Evc.DEVICE_392X]) {
    for (const enabled of [false, true]) {
      const out = Evc.generate({ device, serviceName: 'service-1', cfm: { enabled, mdId: 'md3' } });
      const expected = buildEvcRemovalConfigs(buildEvcRemovalIntent(out)).configs;
      const section = evcXmlRemoval(out);
      assert.equal(section.incomplete, true);
      assert.equal(section.blocks.length, expected.length);
      section.blocks.forEach((block, index) => {
        assert.match(block, /INCOMPLETE: ordered non-atomic delete/);
        assert.match(block, /CFM and classifiers may be shared/);
        assert.match(block, new RegExp(`Operation ${index + 1}/${expected.length}`));
        assert.ok(block.includes(expected[index]));
        assert.equal(parseXml(block).name, 'rpc');
      });
    }
  }
});

test('unsafe EVC removal identities remain non-executable placeholders', () => {
  const out = Evc.generate({ serviceName: 'remote' });
  const section = evcXmlRemoval(out);
  assert.ok(section.blocks.every(block => !block.includes('<rpc')));
  assert.ok(section.blocks.some(block => block.includes('INCOMPLETE')));
});

test('3984 IPv4 data loopback emits the tested merge and delete RPCs', () => {
  const out = Ip.generate({ name: 'snlxlp01', address: '198.18.250.101', prefix: '32' });
  assert.deepEqual(out.errors, []);
  const create = ipXmlConfig(out).blocks[0];
  const remove = ipXmlRemoval(out).blocks[0];
  assert.match(create, /INCOMPLETE: tested only on a 3984/);
  assert.match(create, /<default-operation>merge<\/default-operation>/);
  assert.match(create, /<prefix-length>32<\/prefix-length>/);
  assert.match(remove, /nc:operation="delete"/);
  assert.match(remove, /deletes the entire interface/);
  assert.equal(parseXml(create).name, 'rpc');
  assert.equal(parseXml(remove).name, 'rpc');
});

test('3984 dual-stack data loopback includes both tested address families', () => {
  const out = Ip.generate({ name: 'snlxlp01', address: '198.18.250.101', prefix: '32',
    protocol: 'IPv4 & IPv6', ipv6Address: 'fd82:1234:5678::1', ipv6Prefix: '128' });
  assert.deepEqual(out.errors, []);
  const block = ipXmlConfig(out).blocks[0];
  assert.match(block, /<ipv4 /);
  assert.match(block, /<ipv6 /);
  assert.match(block, /<ip>fd82:1234:5678::1<\/ip><prefix-length>128<\/prefix-length>/);
  assert.equal(parseXml(block).name, 'rpc');
});

test('3984 IPv6-only loopback omits IPv4', () => {
  const out = Ip.generate({ name: 'snlxlp01', protocol: 'IPv6', ipv6Address: 'fd82:1234:5678::1', ipv6Prefix: '128' });
  assert.deepEqual(out.errors, []);
  const block = ipXmlConfig(out).blocks[0];
  assert.match(block, /<ipv6 /);
  assert.doesNotMatch(block, /<ipv4 /);
  assert.equal(parseXml(block).name, 'rpc');
});

test('3984 tagged IPv4 point-to-point emits ordered, separately copyable RPCs', () => {
  const out = Ip.generate({ name: 'snlxip1', address: '198.18.250.5', prefix: '30',
    vlan: '3271', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const create = ipXmlConfig(out);
  const remove = ipXmlRemoval(out);
  assert.equal(create.blocks.length, 4);
  assert.equal(remove.blocks.length, 4);
  assert.match(create.blocks[0], /CLASSIFIER_3271/);
  assert.match(create.blocks[0], /shared classifier merge can modify an existing classifier/);
  assert.match(create.blocks[0], /Compare its complete configuration and references/);
  assert.match(create.blocks[1], /fd_snlxip1/);
  assert.match(create.blocks[2], /int_snlxip1/);
  assert.match(create.blocks[3], /fp5_snlxip1/);
  assert.match(remove.blocks[0], /fp5_snlxip1/);
  assert.match(remove.blocks[3], /classifier may be shared/);
  for (const section of [create, remove]) {
    assert.equal(section.incomplete, true);
    section.blocks.forEach((block, index) => {
      assert.match(block, /INCOMPLETE: ordered non-atomic/);
      assert.match(block, new RegExp(`Operation ${index + 1}/4`));
      assert.equal(parseXml(block).name, 'rpc');
    });
  }
});

test('3984 tagged IPv4 /31 uses the same ordered routed shape', () => {
  const out = Ip.generate({ name: 'snlxip2', address: '198.18.250.8', prefix: '31',
    vlan: '3272', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const create = ipXmlConfig(out);
  assert.equal(create.blocks.length, 4);
  assert.match(create.blocks[2], /<prefix-length>31<\/prefix-length>/);
  assert.equal(ipXmlRemoval(out).blocks.length, 4);
});

test('3984 tagged IPv4 /29 emits the tested point-to-point shape only', () => {
  const out = Ip.generate({ name: 'snlxip29', address: '198.18.251.1', prefix: '29',
    vlan: '3288', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  assert.equal(config.blocks.length, 4);
  assert.match(config.blocks[2], /<prefix-length>29<\/prefix-length>/);
  assert.equal(ipXmlRemoval(out).blocks.length, 4);
  for (const change of [{ prefix: '17' }, { mtu: '9000' }, { priority: '3' }, { qinq: true }])
    assert.ok(ipXmlConfig(Ip.generate({ ...out.input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 tagged IPv4 /21 emits the tested point-to-point configuration', () => {
  const out = Ip.generate({ name: 'snlxip21', address: '198.18.168.1', prefix: '21',
    vlan: '3392', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  assert.equal(config.blocks.length, 4);
  assert.match(config.blocks[2], /<prefix-length>21<\/prefix-length>/);
  assert.equal(ipXmlRemoval(out).blocks.length, 4);
});

test('3984 tagged IPv4 /20 emits the tested point-to-point configuration', () => {
  const out = Ip.generate({ name: 'snlxip20', address: '198.18.176.1', prefix: '20',
    vlan: '3393', port: '5', mtu: '1500', priority: '7', networkType: 'point-to-point' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  assert.equal(config.blocks.length, 4);
  assert.match(config.blocks[2], /<ip>198\.18\.176\.1<\/ip>/);
  assert.match(config.blocks[2], /<prefix-length>20<\/prefix-length>/);
  for (const block of [...config.blocks, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  for (const change of [{ prefix: '17' }, { mtu: '9000' }, { priority: '3' }, { qinq: true }, { networkType: 'broadcast' }])
    assert.ok(ipXmlConfig(Ip.generate({ ...out.input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 tagged IPv4 point-to-point prefix range is bounded', () => {
  for (const prefix of ['22', '23', '24', '25', '26', '27', '28']) {
    const out = Ip.generate({ name: 'snlxps1', address: '198.18.240.1', prefix, vlan: '3301', port: '5', mtu: '1500' });
    assert.deepEqual(out.errors, []);
    const config = ipXmlConfig(out);
    assert.equal(config.blocks.length, 4);
    assert.ok(config.blocks[2].includes(`<prefix-length>${prefix}</prefix-length>`));
    assert.match(config.blocks[2], /tested only on 3984/);
    for (const block of [...config.blocks, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  }
  const outside = Ip.generate({ name: 'snlxps1', address: '198.18.240.1', prefix: '17', vlan: '3301', port: '5', mtu: '1500' });
  assert.ok(ipXmlConfig(outside).blocks.every(block => !block.includes('<rpc')));
});

test('3984 tagged IPv4 /30 emits the tested 9000-byte interface MTU', () => {
  const out = Ip.generate({ name: 'snlxip6', address: '198.18.250.17', prefix: '30',
    vlan: '3283', port: '5', mtu: '9000' });
  assert.deepEqual(out.errors, []);
  const blocks = ipXmlConfig(out).blocks;
  assert.equal(blocks.length, 4);
  assert.match(blocks[2], /<mtu>9000<\/mtu>/);
  assert.equal(parseXml(blocks[2]).name, 'rpc');
  assert.equal(ipXmlRemoval(out).blocks.length, 4);
});

test('3984 tagged IPv4 /30 broadcast interface uses the tested implicit type', () => {
  const input = { name: 'snlxbcast', address: '198.18.252.1', prefix: '30', vlan: '3299', port: '5', mtu: '1500', networkType: 'broadcast' };
  const out = Ip.generate(input);
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  assert.equal(config.blocks.length, 4);
  for (const block of [...config.blocks, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  assert.doesNotMatch(config.blocks[2], /<type xmlns=/);
  assert.match(config.blocks[2], /broadcast type is implicit.*retain a different type/);
  for (const change of [{ prefix: '29' }, { mtu: '9000' }, { vlan: '0' }, { qinq: true }, { priority: '3', tpid: '88a8' }]) {
    const changed = Ip.generate({ ...input, ...change });
    assert.ok(ipXmlConfig(changed).blocks.every(block => !block.includes('<rpc')));
  }
});

test('3984 tagged dual-stack /31 and /64 emits both addresses with optional link-local', () => {
  const out = Ip.generate({ name: 'snlxip3', address: '198.18.250.10', prefix: '31',
    ipv6Address: 'fd82:1234:5678:4::1', ipv6Prefix: '64', protocol: 'IPv4 & IPv6',
    vlan: '3273', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const create = ipXmlConfig(out);
  assert.equal(create.blocks.length, 4);
  assert.match(create.blocks[2], /<prefix-length>31<\/prefix-length>/);
  assert.match(create.blocks[2], /<prefix-length>64<\/prefix-length>/);
  assert.equal(parseXml(create.blocks[2]).name, 'rpc');
  const linkLocal = Ip.generate({ ...out.input, ipv6LinkLocal: 'fe80::1' });
  const withLinkLocal = ipXmlConfig(linkLocal);
  assert.match(withLinkLocal.blocks[2], /<link-local><address>fe80::1<\/address><\/link-local>/);
  assert.equal(parseXml(withLinkLocal.blocks[2]).name, 'rpc');
});

test('3984 tagged IPv6-only /64 emits no IPv4 address and ordered removals', () => {
  const out = Ip.generate({ name: 'snlxip4', ipv6Address: 'fd82:1234:5678:5::1',
    ipv6Prefix: '64', protocol: 'IPv6', vlan: '3274', port: '5', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const create = ipXmlConfig(out);
  assert.equal(create.blocks.length, 4);
  assert.match(create.blocks[2], /<ip>fd82:1234:5678:5::1<\/ip>/);
  assert.doesNotMatch(create.blocks[2], /<ipv4/);
  assert.equal(parseXml(create.blocks[2]).name, 'rpc');
  assert.equal(ipXmlRemoval(out).blocks.length, 4);
  const withLinkLocal = ipXmlConfig(Ip.generate({ ...out.input, ipv6LinkLocal: 'fe80::55' }));
  assert.match(withLinkLocal.blocks[2], /<link-local><address>fe80::55<\/address><\/link-local>/);
  assert.equal(parseXml(withLinkLocal.blocks[2]).name, 'rpc');
  for (const change of [{ ipv6Prefix: '63' }, { ipv6LinkLocal: '2001::1' }]) {
    assert.ok(ipXmlConfig(Ip.generate({ ...out.input, ...change })).blocks.every(block => !block.includes('<rpc')));
  }
});

test('3984 IPv4 /30 supports the tested PCP 3 and 88a8 tag transform', () => {
  const out = Ip.generate({ name: 'snlxpc1', address: '198.18.250.29', prefix: '30',
    networkType: 'point-to-point', port: '5', vlan: '3279', mtu: '1500', priority: '3', tpid: '88a8' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  assert.equal(config.blocks.length, 4);
  assert.match(config.blocks[3], /<push-tpid>tpid-88a8<\/push-tpid><push-pcp>pcp-3<\/push-pcp><push-vid>3279<\/push-vid>/);
  assert.equal(parseXml(config.blocks[3]).name, 'rpc');
  for (const change of [{ priority: '2' }, { tpid: '9100' }, { qinq: true }])
    assert.ok(ipXmlConfig(Ip.generate({ ...out.input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 tagged IPv4 /30 point-to-point maps all tested 8100 PCP values', () => {
  const input = { name: 'snlxipq0', address: '198.18.170.1', prefix: '30',
    vlan: '3360', port: '5', mtu: '1500' };
  for (const priority of [0, 7]) {
    const out = Ip.generate({ ...input, priority: String(priority) });
    const blocks = ipXmlConfig(out).blocks;
    assert.equal(blocks.length, 4);
    assert.equal(parseXml(blocks[3]).name, 'rpc');
    if (priority < 7) assert.ok(blocks[3].includes(`<push-pcp>pcp-${priority}</push-pcp>`));
    else assert.doesNotMatch(blocks[3], /<push-pcp>/);
    assert.equal(ipXmlRemoval(out).blocks.length, 4);
  }
  for (const change of [{ priority: '6', prefix: '29' }, { priority: '6', networkType: 'broadcast' },
    { priority: '6', qinq: true, tpid: '88a8' }, { priority: '6', mtu: '9000' }])
    assert.ok(ipXmlConfig(Ip.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 untagged IPv4 /30 uses the untagged classifier and no tag transforms', () => {
  const out = Ip.generate({ name: 'snlxut1', address: '198.18.250.25', prefix: '30',
    networkType: 'point-to-point', port: '5', vlan: '0', mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  const removal = ipXmlRemoval(out);
  assert.equal(config.blocks.length, 4);
  assert.equal(removal.blocks.length, 4);
  assert.match(config.blocks[0], /<name>CLASSIFIER_4096<\/name>/);
  assert.match(config.blocks[0], /<untagged-exclude-priority-tagged>true<\/untagged-exclude-priority-tagged>/);
  assert.match(config.blocks[3], /<classifier-list>CLASSIFIER_4096<\/classifier-list>/);
  assert.doesNotMatch(config.blocks[3], /l2-transform/);
  assert.match(removal.blocks[3], /classifier may be shared/);
  for (const block of [...config.blocks, ...removal.blocks])
    assert.equal(parseXml(block).name, 'rpc');
});

test('3984 tagged QinQ IPv4 /30 emits tested ordered configuration and deletion', () => {
  const out = Ip.generate({ name: 'snlxq1', address: '198.18.250.17', prefix: '30',
    networkType: 'point-to-point', port: '5', vlan: '3273', innerVlan: '3274', qinq: true, mtu: '1500' });
  assert.deepEqual(out.errors, []);
  const config = ipXmlConfig(out);
  const removal = ipXmlRemoval(out);
  assert.equal(config.blocks.length, 4);
  assert.equal(removal.blocks.length, 4);
  for (const block of [...config.blocks, ...removal.blocks]) {
    assert.match(block, /INCOMPLETE/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  assert.match(config.blocks[0], /<vtags><tag>1<\/tag><vlan-id>3273<\/vlan-id><\/vtags><vtags><tag>2<\/tag><vlan-id>3274<\/vlan-id><\/vtags>/);
  assert.match(config.blocks[1], /<initiate-l2-transform>.*<push-vid>3274<\/push-vid>/s);
  assert.match(config.blocks[3], /<classifier-list>CLASSIFIER_3273:3274<\/classifier-list>/);
  assert.match(removal.blocks[3], /<name>CLASSIFIER_3273:3274<\/name>/);
  const pcp = ipXmlConfig(Ip.generate({ ...out.input, priority: '3' }));
  assert.match(pcp.blocks[1], /<push-pcp>pcp-3<\/push-pcp><push-vid>3274<\/push-vid>/);
  assert.match(pcp.blocks[3], /<push-pcp>pcp-3<\/push-pcp><push-vid>3273<\/push-vid>/);
  for (const block of pcp.blocks) assert.equal(parseXml(block).name, 'rpc');
});

test('untested routed variants remain placeholders', () => {
  const base = { name: 'snlxip1', address: '198.18.250.5', prefix: '30', vlan: '3271', port: '5', mtu: '1500' };
  for (const change of [
    { vlan: '0', prefix: '31' },     { qinq: true, prefix: '31' }, { tpid: '88a8' }, { priority: '6', prefix: '29' },
    { mtu: '8000' }, { networkType: 'broadcast', prefix: '29' }, { role: 'Management' },
    { protocol: 'IPv4 & IPv6' }, { prefix: '17' },
  ]) {
    const out = Ip.generate({ ...base, ...change });
    assert.ok(ipXmlConfig(out).blocks.every(block => !block.includes('<rpc')));
    assert.ok(ipXmlRemoval(out).blocks.every(block => !block.includes('<rpc')));
  }
});

test('other loopback types, protected names and routed interfaces remain placeholders', () => {
  for (const input of [
    { prefix: '32', role: 'Management' },
    { prefix: '32', name: 'remote' },
    { prefix: '32', platform: Ip.PLATFORMS[0], protocol: 'IPv4 & IPv6', ipv6Prefix: '128' },
    { prefix: '29' },
  ]) {
    const out = Ip.generate(input);
    assert.ok(ipXmlConfig(out).blocks.every(block => !block.includes('<rpc')));
    assert.ok(ipXmlRemoval(out).blocks.every(block => !block.includes('<rpc')));
  }
});

test('replayed 3984 /19 and 3926v2 IPv4 sample produce bounded configuration', () => {
  const base = { name: 'snlxsamp', address: '198.18.100.1', prefix: '30',
    vlan: '3493', port: '4', mtu: '1500', priority: '7', tpid: '8100' };
  const input392 = { ...base, platform: Ip.PLATFORMS[0] };
  const create = ipXmlConfig(Ip.generate(input392));
  assert.equal(create.blocks.length, 4);
  assert.match(create.blocks[0], /<filter-parameter>vtag-stack<\/filter-parameter>/);
  assert.match(create.blocks[1], /<vlan-id>3493<\/vlan-id><initiate-l2-transform>.*<push-vid>3493<\/push-vid>/);
  assert.match(create.blocks[2], /<prefix-length>30<\/prefix-length>/);
  assert.doesNotMatch(create.blocks[3], /l2-transform/);
  for (const block of [...create.blocks, ...ipXmlRemoval(Ip.generate(input392)).blocks]) assert.equal(parseXml(block).name, 'rpc');
  const p29 = ipXmlConfig(Ip.generate({ ...input392, prefix: '29' }));
  assert.equal(p29.blocks.length, 4);
  assert.match(p29.blocks[2], /<prefix-length>29<\/prefix-length>/);
  for (const prefix of [17, 31]) {
    const config = ipXmlConfig(Ip.generate({ ...input392, prefix: String(prefix) }));
    assert.equal(config.blocks.length, 4);
    assert.match(config.blocks[2], new RegExp(`<prefix-length>${prefix}</prefix-length>`));
  }
  for (const change of [{ prefix: '16' }, { mtu: '9000' },
    { tpid: '9100' }, { networkType: 'broadcast' }, { role: 'Management' }])
    assert.ok(ipXmlConfig(Ip.generate({ ...input392, ...change })).blocks.every(block => !block.includes('<rpc')));
  const p19 = ipXmlConfig(Ip.generate({ ...base, address: '198.18.96.1', prefix: '19' }));
  assert.equal(p19.blocks.length, 4);
  assert.match(p19.blocks[2], /<prefix-length>19<\/prefix-length>/);
  const p18 = ipXmlConfig(Ip.generate({ ...base, address: '198.18.96.1', prefix: '18' }));
  assert.equal(p18.blocks.length, 4);
  assert.match(p18.blocks[2], /<prefix-length>18<\/prefix-length>/);
  assert.match(p18.blocks[3], /<pop-type\/>/);
});

test('3926v2 tagged routed interface maps PCP in the FD initiate transform', () => {
  const input = { platform: Ip.PLATFORMS[0], name: 'snlxpcp', address: '198.18.92.1',
    prefix: '30', vlan: '3951', port: '4', mtu: '1500', priority: '3', tpid: '8100' };
  for (const priority of ['0', '3', '6', '7']) {
    const out = Ip.generate({ ...input, priority });
    const blocks = ipXmlConfig(out).blocks;
    assert.equal(blocks.length, 4);
    if (priority === '7') assert.doesNotMatch(blocks[1], /<push-pcp>/);
    else assert.match(blocks[1], new RegExp(`<push-pcp>pcp-${priority}</push-pcp><push-vid>3951</push-vid>`));
    for (const block of [...blocks, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  }
  const ipv6 = Ip.generate({ ...input, protocol: 'IPv6', ipv6Address: 'fd82:1234:5678::1', ipv6Prefix: '64' });
  assert.match(ipXmlConfig(ipv6).blocks[1], /<push-pcp>pcp-3<\/push-pcp>/);
  const alternate = ipXmlConfig(Ip.generate({ ...input, tpid: '88a8' })).blocks;
  assert.match(alternate[1], /<push-pcp>pcp-3<\/push-pcp><push-tpid>tpid-88a8<\/push-tpid><push-vid>3951<\/push-vid>/);
  for (const change of [{ vlan: '0' }, { tpid: '9100' }, { qinq: true }])
    assert.ok(ipXmlConfig(Ip.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3926v2 untagged IPv4 /17 through /31 emits the routed-interface edits', () => {
  const input = { platform: Ip.PLATFORMS[0], name: 'snlxuntag', address: '198.18.92.1',
    prefix: '30', vlan: '0', port: '4', mtu: '1500', priority: '7', tpid: '8100' };
  const out = Ip.generate(input);
  const create = ipXmlConfig(out).blocks;
  assert.equal(create.length, 4);
  assert.match(create[0], /<name>CLASSIFIER_4096<\/name>.*<untagged-exclude-priority-tagged>true/);
  assert.doesNotMatch(create[1], /<vlan-id>|<initiate-l2-transform>/);
  assert.match(create[2], /<prefix-length>30<\/prefix-length>/);
  assert.doesNotMatch(create[3], /l2-transform/);
  for (const block of [...create, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  for (const prefix of [17, 31]) {
    const variant = Ip.generate({ ...input, prefix: String(prefix) });
    const config = ipXmlConfig(variant);
    assert.equal(config.blocks.length, 4);
    assert.match(config.blocks[2], new RegExp(`<prefix-length>${prefix}</prefix-length>`));
    for (const block of [...config.blocks, ...ipXmlRemoval(variant).blocks]) assert.equal(parseXml(block).name, 'rpc');
  }
  assert.ok(ipXmlConfig(Ip.generate({ ...input, prefix: '16' })).blocks.every(block => !block.includes('<rpc')));
});

test('3926v2 tagged IPv6 /62 through /127 emits routed-interface edits', () => {
  const input = { platform: Ip.PLATFORMS[0], name: 'snlxipv6', protocol: 'IPv6',
    ipv6Address: 'fd82:1234:5678::1', ipv6Prefix: '64', vlan: '3957',
    port: '4', mtu: '1500', priority: '7', tpid: '8100' };
  const out = Ip.generate(input);
  const create = ipXmlConfig(out).blocks;
  assert.equal(create.length, 4);
  assert.match(create[1], /<vlan-id>3957<\/vlan-id>.*<push-vid>3957<\/push-vid>/);
  assert.match(create[2], /<ipv6.*<prefix-length>64<\/prefix-length>/);
  assert.doesNotMatch(create[2], /<ipv4/);
  for (const block of [...create, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  for (const prefix of [62, 127]) {
    const variant = Ip.generate({ ...input, ipv6Prefix: String(prefix) });
    const blocks = ipXmlConfig(variant).blocks;
    assert.equal(blocks.length, 4);
    assert.match(blocks[2], new RegExp(`<prefix-length>${prefix}</prefix-length>`));
    for (const block of [...blocks, ...ipXmlRemoval(variant).blocks]) assert.equal(parseXml(block).name, 'rpc');
  }
  for (const change of [{ ipv6Prefix: '61' }, { vlan: '0' }, { ipv6LinkLocal: 'fe80::1' }]) {
    assert.ok(ipXmlConfig(Ip.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
  }
});

test('3926v2 tagged dual-stack /30 and /64 emits the verified routed-interface edits', () => {
  const input = { platform: Ip.PLATFORMS[0], name: 'snlxdual', protocol: 'IPv4 & IPv6',
    address: '198.18.92.1', prefix: '30', ipv6Address: 'fd82:1234:5678::1',
    ipv6Prefix: '64', vlan: '3957', port: '4', mtu: '1500', priority: '7', tpid: '8100' };
  const out = Ip.generate(input);
  const create = ipXmlConfig(out).blocks;
  assert.equal(create.length, 4);
  assert.match(create[2], /<ipv4.*<prefix-length>30<\/prefix-length>.*<ipv6.*<prefix-length>64<\/prefix-length>/);
  for (const block of [...create, ...ipXmlRemoval(out).blocks]) assert.equal(parseXml(block).name, 'rpc');
  for (const change of [{ prefix: '31' }, { ipv6Prefix: '63' }, { vlan: '0' }, { ipv6LinkLocal: 'fe80::1' }]) {
    assert.ok(ipXmlConfig(Ip.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
  }
});

test('3926v2 IPv4 and IPv6 data loopbacks emit merge and delete', () => {
  const input = { platform: Ip.PLATFORMS[0], name: 'snlxrpc392', address: '198.18.99.1', prefix: '32' };
  const out = Ip.generate(input);
  assert.match(ipXmlConfig(out).blocks[0], /<prefix-length>32<\/prefix-length>/);
  assert.equal(parseXml(ipXmlConfig(out).blocks[0]).name, 'rpc');
  assert.match(ipXmlRemoval(out).blocks[0], /nc:operation="delete"/);
  const ipv6 = Ip.generate({ ...input, protocol: 'IPv6', ipv6Address: 'fd82:1234:5678::1', ipv6Prefix: '128' });
  assert.match(ipXmlConfig(ipv6).blocks[0], /<prefix-length>128<\/prefix-length>/);
  assert.doesNotMatch(ipXmlConfig(ipv6).blocks[0], /<ipv4/);
  assert.equal(parseXml(ipXmlConfig(ipv6).blocks[0]).name, 'rpc');
  assert.match(ipXmlRemoval(ipv6).blocks[0], /nc:operation="delete"/);
  for (const change of [{ role: 'Management' }, { name: 'remote' },
    { protocol: 'IPv4 & IPv6', ipv6Prefix: '128' }])
    assert.ok(ipXmlConfig(Ip.generate({ ...input, ...change })).blocks.every(block => !block.includes('<rpc')));
});

test('3984 QinQ standard SAT profile maps the verified shape only', () => {
  const input = { name: 'snlxqinq', kpiProfileName: 'snlxkqinq', encapType: 'qinq',
    vlan: '301', sVlan: '302', dscp: '0', bandwidth: '500', frameSizes: '68,128,9000',
    generatorIp: '198.18.100.1', reflectorIp: '198.18.100.2', reflectorMac: '02:00:00:00:00:02' };
  const profile = satXmlGeneratorConfig(Sat.generate(input)).blocks.find(block => block.includes('<test-profile>'));
  assert.ok(profile);
  assert.match(profile, /<encap-type>qinq<\/encap-type>/);
  assert.match(profile, /<s-vid>302<\/s-vid>/);
  assert.match(profile, /<c-vid>301<\/c-vid>/);
  assert.equal(parseXml(profile).name, 'rpc');
  for (let mask = 1; mask < 16; mask++) {
    const types = ['throughput', 'latency', 'frameloss', 'pdv'].filter((_, bit) => mask & (1 << bit));
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, dscp: '46', testTypes: types }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    for (const type of ['throughput', 'latency', 'frameloss', 'pdv'])
      assert.equal(block.includes(`<${type}-test>true</${type}-test>`), types.includes(type));
  }
  for (let dscp = 0; dscp <= 63; dscp++) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, dscp: String(dscp) }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, new RegExp(`<dscp>${dscp}</dscp>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const bandwidth of ['1', '500', '1000', '10000', '12000', '100000']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth, dscp: '45' }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, new RegExp(`<bandwidth>${bandwidth}</bandwidth>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const frameSizes of ['68', '9000', '9001', '9800', '68,512,1518', '68,128,512,9000', '68,128,256,512,1024,1518,2000,4000,8000,9000']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45', frameSizes }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    for (const size of frameSizes.split(',')) assert.ok(block.includes(`<frame-size>${size}</frame-size>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const customDuration of ['15', '60', '65535']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45',
      frameSizes: '68,512,1518', duration: 'Custom', customDuration }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, new RegExp(`<duration>tCustom</duration><custom-duration>${customDuration}</custom-duration>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const duration of ['Once', '15min', '1hr', '6hr', '24hr', 'Indefinite']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45',
      frameSizes: '68,512,1518', duration }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, new RegExp(`<duration>t${duration}</duration>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const interval of ['tCompletion', 't15min', 't1hr', 't2hr', 't6hr']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45',
      frameSizes: '68,512,1518', interval }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, new RegExp(`<interval>${interval}</interval>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const fields of [
    { maxSearches: '1', maxSamples: '2', samplingInterval: '1', excessBandwidth: '1' },
    { maxSearches: '16', maxSamples: '20', samplingInterval: '600', excessBandwidth: '100000' },
  ]) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45',
      frameSizes: '68,512,1518', ...fields }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    for (const [field, value] of Object.entries({ 'max-searches': fields.maxSearches,
      'max-samples': fields.maxSamples, 'sampling-interval': fields.samplingInterval,
      'excess-bandwidth': fields.excessBandwidth })) assert.ok(block.includes(`<${field}>${value}</${field}>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const customPayload of ['lab sample', 'Café ✓']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, bandwidth: '1000', dscp: '45',
      frameSizes: '68,512,1518', resultMode: 'payload', customPayload }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.match(block, /<tput-bw-calculation-mode>payload<\/tput-bw-calculation-mode>/);
    assert.ok(block.includes(`<custom-payload>${Sat.encodePayload(customPayload)}</custom-payload>`));
    assert.match(block, /One ASCII payload matched CLI and NETCONF profile readback on a 3984 and a 5170/);
    assert.equal(parseXml(block).name, 'rpc');
  }
  const noPayload = satXmlGeneratorConfig(Sat.generate({ ...input, customPayload: '' }))
    .blocks.find(item => item.includes('<test-profile>'));
  assert.ok(noPayload);
  assert.doesNotMatch(noPayload, /<custom-payload>/);
  assert.equal(parseXml(noPayload).name, 'rpc');
  const yellow = satXmlGeneratorConfig(Sat.generate({ ...input, color: 'yellow', excessBandwidth: '500' }))
    .blocks.find(item => item.includes('<test-profile>'));
  assert.ok(yellow);
  assert.match(yellow, /<s-color>yellow<\/s-color>.*<c-color>yellow<\/c-color>/);
  assert.equal(parseXml(yellow).name, 'rpc');
  for (let pcp = 0; pcp <= 7; pcp++) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, priorityCodePoints: [`pcp${pcp}`] }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.ok(block.includes(`<s-pcp>pcp${pcp}</s-pcp>`));
    assert.ok(block.includes(`<c-pcp>pcp${pcp}</c-pcp>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const tpid of ['0x8100', '0x88a8', '0x9100']) {
    const block = satXmlGeneratorConfig(Sat.generate({ ...input, tpid }))
      .blocks.find(item => item.includes('<test-profile>'));
    assert.ok(block);
    assert.ok(block.includes(`<tpid>${tpid}</tpid>`));
    assert.equal(parseXml(block).name, 'rpc');
  }
  for (const change of [{ dscp: '64' }, { frameSizes: '68,68' }, { frameSizes: '9801' }, { frameSizes: '68,128,256,512,1024,1518,2000,4000,7000,8000,9000' }, { bandwidth: '100001' }]) {
    const blocks = satXmlGeneratorConfig(Sat.generate({ ...input, ...change })).blocks;
    assert.ok(blocks.every(block => !block.includes('<test-profile>')));
  }
});

test('3984 QinQ SAT generator instance maps both VLAN tags', () => {
  const out = Sat.generate({ name: 'snlxqinst', kpiProfileName: 'snlxkqinst',
    encapType: 'qinq', vlan: '301', sVlan: '302', frameSizes: '68,128,9000',
    generatorPort: '4', generatorFlowPoint: 'fp4_snlxqinst' });
  const block = satXmlGeneratorConfig(out).blocks.find(item => item.includes('<test-instance>'));
  assert.ok(block);
  assert.match(block, /<flow-point-id>fp4_snlxqinst<\/flow-point-id>/);
  assert.match(block, /<s-vid>302<\/s-vid><c-vid>301<\/c-vid>/);
  assert.equal(parseXml(block).name, 'rpc');
});

test('3926v2 representative MTU port commands map even when service shape remains unsupported', () => {
  const out = Evc.generate({ device: Evc.DEVICE_392X, serviceName: 'snlxmtu', emitMtu: true,
    left: { port: '4', vlan: '3360', mtu: '1522' },
    right: { port: '3', vlan: '3360', mtu: '1500' }, cfm: { enabled: false } });
  const blocks = evcXmlConfig(out).blocks;
  assert.ok(blocks.some(block => block.includes('<name>4</name><mtu>1522</mtu>')));
  assert.ok(blocks.some(block => block.includes('<name>3</name><mtu>1500</mtu>')));
  const invalidMtu = Evc.generate({ ...out.input, left: { ...out.input.left, mtu: '63' } });
  assert.ok(evcXmlConfig(invalidMtu).blocks.some(block => block.includes('mtu 63') && !block.includes('<rpc')));
});

test('3926v2 fixed CoS values compose with a verified service shape', () => {
  const input = { device: Evc.DEVICE_392X, serviceName: 'snlxqos',
    left: { port: '4', vlan: '3360', fixedCos: '3' },
    right: { port: '3', vlan: '3360', fixedCos: '2' }, cfm: { enabled: false } };
  for (let cos = 0; cos <= 7; cos++) {
    const blocks = evcXmlConfig(Evc.generate({ ...input, left: { ...input.left, fixedCos: String(cos) } })).blocks;
    const fixed = blocks.find(block => block.includes(`<name>4</name><fixed-cos>${cos * 8}</fixed-cos><fixed-color>green</fixed-color>`));
    assert.ok(fixed);
    assert.equal(parseXml(fixed).name, 'rpc');
    assert.ok(blocks.some(block => block.includes('create-only draft for 3926 UNI-UNI')));
  }
  const unsupported = evcXmlConfig(Evc.generate({ ...input, left: { ...input.left, fixedCos: '8' } })).blocks;
  assert.ok(unsupported.some(block => block.includes('fixed-cos 64') && !block.includes('<rpc')));
  const unsupportedShape = evcXmlConfig(Evc.generate({ ...input, serviceType: 'ELINE',
    right: { ...input.right, role: 'ENNI', vlan: '3361' } })).blocks;
  assert.ok(unsupportedShape.some(block => block.includes('NETCONF equivalent not verified')));
  const conflict = Evc.generate({ ...input, left: { ...input.left, frameToCos: 'test-map' } });
  assert.ok(evcXmlConfig(conflict).blocks.every(block => !block.includes('<fixed-cos>24</fixed-cos>')));
  const blocks = evcXmlConfig(Evc.generate({ ...input, right: { port: '3', vlan: '3360' } })).blocks;
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /<fixed-cos>24<\/fixed-cos>/);
  assert.match(blocks[1], /<classifiers /);
  assert.match(blocks[2], /<fds /);
  assert.ok(blocks.every(block => !block.includes('NETCONF equivalent not verified')));
});

test('3926v2 map policies emit separate bounded port edits', () => {
  const input = { device: Evc.DEVICE_392X, serviceName: 'snlxqos',
    left: { port: '4', vlan: '3360', mapPolicy: 'dscp' },
    right: { port: '3', vlan: '3360', mapPolicy: 'outer-tag', frameToCos: 'sample-map' },
    cfm: { enabled: false } };
  const blocks = evcXmlConfig(Evc.generate(input)).blocks;
  for (const [port, policy] of [['4', 'dscp'], ['3', 'outer-tag']]) {
    const block = blocks.find(item => item.includes(`<name>${port}</name><frame-to-cos-map-policy>${policy}</frame-to-cos-map-policy>`));
    assert.ok(block);
    assert.equal(parseXml(block).name, 'rpc');
  }
  const map = blocks.find(block => block.includes('<name>3</name><frame-to-cos-map>sample-map</frame-to-cos-map>'));
  assert.ok(map);
  assert.equal(parseXml(map).name, 'rpc');
  const unsafe = Evc.generate({ ...input, right: { ...input.right, frameToCos: 'bad<map' } });
  const unsafeBlocks = evcXmlConfig(unsafe).blocks;
  assert.ok(unsafeBlocks.some(block => block.includes('frame-to-cos-map bad<map') && !block.includes('<rpc')));
  assert.ok(unsafeBlocks.some(block => block.includes('NETCONF equivalent not verified')));
  const invalid = Evc.generate({ ...input, left: { ...input.left, fixedCos: '3' } });
  assert.ok(evcXmlConfig(invalid).blocks.every(block => !block.includes('<frame-to-cos-map-policy>')));
});
