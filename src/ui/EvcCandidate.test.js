import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_392X, DEVICE_OTHER, FIXED_COS, MAP_POLICIES, TPIDS, VLAN_OPS, CCM_INTERVALS, PRIORITIES } from '../generator/l2evc.js';
import { generate } from '../generator/legacy-fixtures.js';
import { CFM_EXTRA_FIELDS, cfmOptionActive } from '../generator/cfm-options.js';
import { SERVICE_FIELDS, SIDE_BASIC, SIDE_ADVANCED, CFM_BASIC, CFM_ADVANCED } from '../schema/l2-fields.js';
import { buildEvcIntent, buildEvcRemovalIntent, candidateIssues } from './EvcCandidate.ts';
import { evcXmlRemoval } from './EvcXml.ts';
import { parseEvcIntent } from '../generator/evc-intent.ts';
import { buildEvcCreateDraft } from '../generator/evc-create-draft.ts';

const candidate = {
  cfm: { enabled: false },
  right: { role: 'ENNI', vlan: '200' },
};

test('removal intent uses generated object identities', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) {
    for (const enabled of [false, true]) {
      const output = generate({ device, serviceName: 'service-1', cfm: { enabled, mdId: 'md3', maName: 'association-1' } });
      const intent = buildEvcRemovalIntent(output);
      assert.ok(intent);
      assert.equal(intent.model, device === DEVICE_392X ? '3926' : '3984');
      assert.equal(intent.fd, 'service-1');
      assert.deepEqual(intent.classifiers, [...new Set([...output.vars.left.classifiers, ...output.vars.right.classifiers])]);
      assert.deepEqual(intent.endpoints, [
        { port: output.vars.left.lp, fp: output.vars.left.fp },
        { port: output.vars.right.lp, fp: output.vars.right.fp },
      ]);
      assert.deepEqual(intent.association, enabled ? { domain: 'md3', name: 'association-1' } : undefined);
    }
  }
  for (const input of [
    { serviceName: 'remote-fd' },
    { serviceName: 'invalid;command' },
    { left: { port: '1' }, right: { port: '1' } },
    { cfm: { enabled: true, mdId: 'bad domain' } },
    { left: { port: 'LAG', lagName: 'remote' } },
  ]) assert.equal(buildEvcRemovalIntent(generate(input)), null);
});

test('removal XML follows the CLI order and includes each selected classifier once', () => {
  const out = generate({ left: { vlan: '101,103' }, right: { vlan: '101,103' }, cfm: { enabled: false } });
  const xml = evcXmlRemoval(out).blocks;
  assert.equal(xml.length, out.nuke.length);
  assert.match(xml[0], new RegExp(out.vars.right.fp));
  assert.match(xml[1], new RegExp(out.vars.left.fp));
  assert.match(xml[2], /<fds/);
  assert.match(xml[3], /<classifiers.*CLASSIFIER_101/);
  assert.match(xml[4], /<classifiers.*CLASSIFIER_103/);
});

test('draft intent describes the 3984 UNI-ENNI classifiers and automatic transforms', () => {
  const intent = buildEvcIntent(generate(candidate));
  assert.deepEqual(intent, {
    shape: '3984 UNI-ENNI',
    forwardingDomain: { name: 'test1', description: 'test1', mode: 'vpls' },
    classifiers: [{ name: 'CLASSIFIER_101', vlanId: 101 }, { name: 'CLASSIFIER_200', vlanId: 200 }],
    endpoints: [
      { side: 'left', flowPoint: 'fp1_test1', logicalPort: '1', classifiers: ['CLASSIFIER_101'],
        ingress: null, egress: null },
      { side: 'right', flowPoint: 'fp2_test1', logicalPort: '2', classifiers: ['CLASSIFIER_200'],
        ingress: { name: 'ingressPop', operation: 'pop-type' },
        egress: { name: 'egressPush200', operation: 'push-vid', tpid: 'tpid-8100', vlanId: 200 } },
    ],
  });
});

test('draft intent describes 3926 transforms and deduplicates a shared classifier', () => {
  const intent = buildEvcIntent(generate({ device: DEVICE_392X, cfm: { enabled: false } }));
  assert.equal(intent.shape, '3926 UNI-UNI');
  assert.deepEqual(intent.forwardingDomain, { name: 'test1', description: 'test1', mode: 'vpls', vlanId: 83 });
  assert.deepEqual(intent.classifiers, [{ name: 'CLASSIFIER_101', vlanId: 101 }]);
  for (const endpoint of intent.endpoints) {
    assert.deepEqual(endpoint.classifiers, ['CLASSIFIER_101']);
    assert.deepEqual(endpoint.ingress, { name: 'ingressPush83', operation: 'push-vid', tpid: 'tpid-8100', vlanId: 83 });
    assert.deepEqual(endpoint.egress, { name: 'egressPop', operation: 'pop-type' });
  }
});

test('ELINE produces a VPWS forwarding domain for both supported device shapes', () => {
  for (const input of [
    { ...candidate, serviceType: 'ELINE' },
    { device: DEVICE_392X, serviceType: 'ELINE', cfm: { enabled: false } },
  ]) {
    const output = generate(input);
    const intent = buildEvcIntent(output);
    assert.ok(intent);
    assert.equal(intent.forwardingDomain.mode, 'vpws');
    assert.deepEqual(parseEvcIntent(intent), intent);
    assert.match(buildEvcCreateDraft(intent).xml, /<mode>vpws<\/mode>/);
    assert.ok(output.config.some(line => line.text.includes(' mode vpws')));
  }
});

test('manual transforms and TPIDs are included in the create XML draft', () => {
  for (const [input, expected] of [
    [{ ...candidate, right: { role: 'ENNI', vlan: '200', ingressOp: 'no-op',
      egressOp: 'stamp-vid-value', egressTpid: 'tpid-88a8' } },
    ['<stamp-tpid>tpid-88a8</stamp-tpid>', '<stamp-pcp>map</stamp-pcp>', '<stamp-vid-value>200</stamp-vid-value>']],
    [{ device: DEVICE_392X, cfm: { enabled: false },
      left: { ingressOp: 'stamp-vid-value', egressOp: 'stamp-vid-value', egressTpid: 'tpid-9100' } },
    ['<stamp-pcp>map</stamp-pcp>', '<stamp-vid-value>83</stamp-vid-value>', '<stamp-tpid>tpid-9100</stamp-tpid>']],
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent);
    const { xml } = buildEvcCreateDraft(intent);
    for (const field of expected) assert.ok(xml.includes(field), field);
    if (input.device === DEVICE_392X) assert.equal(intent.endpoints[0].ingress.tpid, undefined);
  }
});

test('non-392x manual ingress VLAN is carried into each selected transform', () => {
  for (const operation of ['push-vid', 'stamp-vid-value']) {
    const output = generate({ ...candidate, fdSvlan: '321',
      left: { ingressOp: operation }, right: { role: 'ENNI', vlan: '200', ingressOp: operation } });
    const intent = buildEvcIntent(output);
    assert.ok(intent);
    assert.deepEqual(intent.endpoints.map(endpoint => endpoint.ingress.vlanId), [321, 321]);
    const xml = buildEvcCreateDraft(intent).xml;
    const element = operation === 'push-vid' ? 'push-vid' : 'stamp-vid-value';
    assert.equal((xml.match(new RegExp(`<${element}>321</${element}>`, 'g')) ?? []).length, 2);
    assert.equal(intent.forwardingDomain.vlanId, undefined);
  }
});

test('supported manual transforms and TPIDs stay on their selected endpoint and direction', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const side of ['left', 'right']) {
    for (const direction of ['ingress', 'egress']) for (const operation of VLAN_OPS) {
      if (device === DEVICE_392X && direction === 'egress' && operation === 'push-vid') continue;
      const usesTpid = ['push-vid', 'stamp-vid-value'].includes(operation);
      const tpids = usesTpid && !(device === DEVICE_392X && direction === 'ingress') ? TPIDS : ['tpid-8100'];
      for (const tpid of tpids) {
        const base = { ...candidate, device, fdSvlan: '321' };
        const input = { ...base, [side]: { ...(side === 'right' ? candidate.right : {}),
          [`${direction}Op`]: operation, [`${direction}Tpid`]: tpid } };
        const output = generate(input);
        const intent = buildEvcIntent(output);
        assert.ok(intent, `${device} ${side} ${direction} ${operation} ${tpid}`);
        const index = side === 'left' ? 0 : 1;
        const selected = intent.endpoints[index], other = intent.endpoints[1 - index];
        const baseline = buildEvcIntent(generate(base));
        assert.ok(baseline);
        assert.deepEqual(other, baseline.endpoints[1 - index]);
        const fps = buildEvcCreateDraft(intent).xml.match(/<fp\b[^>]*>[\s\S]*?<\/fp>/g) ?? [];
        assert.equal(fps.length, 2);
        const tag = `${direction}-l2-transform`;
        const transformXml = fps[index].match(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`))?.[0];
        if (operation === 'no-op') {
          assert.equal(selected[direction], null);
          assert.equal(transformXml, undefined);
          continue;
        }
        assert.ok(transformXml);
        assert.equal(selected[direction].operation, operation);
        if (operation === 'pop-type') {
          assert.match(transformXml, /<pop-type\/>/);
        } else {
          const vid = direction === 'ingress' ? 321 : side === 'left' ? 101 : 200;
          const action = operation === 'push-vid' ? 'push' : 'stamp';
          assert.equal(selected[direction].vlanId, vid);
          assert.ok(transformXml.includes(`<${action}-${action === 'push' ? 'vid' : 'vid-value'}>${vid}</${action}-${action === 'push' ? 'vid' : 'vid-value'}>`));
          if (device === DEVICE_392X && direction === 'ingress' && operation === 'stamp-vid-value') {
            assert.doesNotMatch(transformXml, /<stamp-tpid>/);
          } else {
            assert.ok(transformXml.includes(`<${action}-tpid>${tpid}</${action}-tpid>`));
          }
        }
        assert.ok(output.config.some(line => line.text.includes(`fps fp ${selected.flowPoint} ${direction}-l2-transform`)));
      }
    }
  }
});

test('VLAN lists and ranges are carried from the builder into classifier XML', () => {
  for (const input of [
    { ...candidate, left: { vlan: '101-103, 200, 300-301' } },
    { device: DEVICE_392X, cfm: { enabled: false },
      left: { vlan: '101-103, 200, 300-301' }, right: { vlan: '101-103, 200, 300-301' } },
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent);
    assert.deepEqual(intent.endpoints[0].classifiers, ['CLASSIFIER_101-103', 'CLASSIFIER_200', 'CLASSIFIER_300-301']);
    assert.deepEqual(intent.classifiers.find(item => item.name === 'CLASSIFIER_101-103'),
      { name: 'CLASSIFIER_101-103', vlanId: 101, vlanMax: 103 });
    const { xml } = buildEvcCreateDraft(intent);
    assert.match(xml, /<vlan-id>101<\/vlan-id><vlan-id-max>103<\/vlan-id-max>/);
    assert.equal((xml.match(/<classifier-list>CLASSIFIER_101-103<\/classifier-list>/g) ?? []).length,
      input.device === DEVICE_392X ? 2 : 1);
    assert.deepEqual(parseEvcIntent(intent), intent);
  }
});

test('untagged, all-tag and L2CP selections produce their classifier and FD fields', () => {
  for (const input of [
    { ...candidate, left: { allTags: true, untagged: true, l2cp: true }, l2cpProfile: 'FWD_ALL' },
    { device: DEVICE_392X, cfm: { enabled: false }, l2cpProfile: 'custom',
      left: { allTags: true, untagged: true, l2cp: true }, right: { allTags: true, untagged: true } },
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent);
    assert.deepEqual(intent.endpoints[0].classifiers, ['CLASSIFIER_4097', 'CLASSIFIER_4096', 'CLASSIFIER_L2cp']);
    assert.deepEqual(parseEvcIntent(intent), intent);
    const { xml } = buildEvcCreateDraft(intent);
    assert.match(xml, /<vtags><tag>1<\/tag><\/vtags>/);
    assert.doesNotMatch(xml, /<any\s*\/>/);
    assert.match(xml, /<untagged-exclude-priority-tagged>true<\/untagged-exclude-priority-tagged>/);
    assert.match(xml, /<l2cp-exclude-priority-tagged>false<\/l2cp-exclude-priority-tagged>/);
    assert.ok(xml.includes(`<l2cp-profile>${input.l2cpProfile}</l2cp-profile>`));
  }
  assert.equal(buildEvcIntent(generate({ ...candidate, left: { l2cp: true }, l2cpProfile: '' })), null);
});

test('existing LAG names are carried as logical ports on both supported shapes', () => {
  for (const input of [
    { ...candidate, left: { port: 'LAG', lagName: 'LAG-A' } },
    { device: DEVICE_392X, cfm: { enabled: false }, right: { port: 'LAG', lagName: 'uplink_1' } },
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent);
    const endpoint = intent.endpoints.find(item => item.logicalPortKind === 'lag');
    assert.ok(endpoint);
    assert.deepEqual(parseEvcIntent(intent), intent);
    assert.ok(buildEvcCreateDraft(intent).xml.includes(`<logical-port>${endpoint.logicalPort}</logical-port>`));
  }
  assert.equal(buildEvcIntent(generate({ ...candidate, left: { port: 'LAG', lagName: 'bad name' } })), null);
});

test('enabled MTU settings update both selected logical ports in the create XML draft', () => {
  const intent = buildEvcIntent(generate({ ...candidate, emitMtu: true,
    left: { mtu: '9000' }, right: { role: 'ENNI', vlan: '200', mtu: '8000' } }));
  assert.ok(intent);
  assert.deepEqual(intent.endpoints.map(endpoint => endpoint.mtu), [9000, 8000]);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const { xml } = buildEvcCreateDraft(intent);
  assert.match(xml, /nc:operation="merge"><name>1<\/name><mtu>9000<\/mtu>/);
  assert.match(xml, /nc:operation="merge"><name>2<\/name><mtu>8000<\/mtu>/);
  assert.equal(buildEvcIntent(generate({ ...candidate, emitMtu: true, left: { mtu: '0' } })), null);
});

test('QoS and PFG selections follow builder-generated flow-point and logical-port settings', () => {
  const normal = buildEvcIntent(generate({ ...candidate,
    left: { meter: 'meter1', fixedCos: '3', mapPolicy: 'outer-tag', cosToFrame: 'egress-map', pfg: 'root' },
    right: { role: 'ENNI', vlan: '200', pfg: 'leaf' } }));
  assert.ok(normal);
  assert.deepEqual(normal.endpoints[0].qos, { meterProfile: 'meter1', mapPolicy: 'outer-tag',
    frameToCosMap: 'fixed_24', cosToFrameMap: 'egress-map', pfgGroup: 'root' });
  assert.equal(normal.forwardingDomain.pfgProfile, 'default-pfg-profile');
  assert.deepEqual(parseEvcIntent(normal), normal);
  const xml = buildEvcCreateDraft(normal).xml;
  for (const fragment of ['<meter-profile>meter1</meter-profile>', '<map-policy>outer-tag</map-policy>',
    '<frame-to-cos-map>fixed_24</frame-to-cos-map>', '<cos-to-frame-map>egress-map</cos-to-frame-map>',
    '<pfg-group>root</pfg-group>', '<pfg-group>leaf</pfg-group>',
    '<pfg-profile>default-pfg-profile</pfg-profile>']) assert.ok(xml.includes(fragment), fragment);
  const legacy = buildEvcIntent(generate({ device: DEVICE_392X, cfm: { enabled: false }, left: { fixedCos: '5' } }));
  assert.ok(legacy);
  assert.equal(legacy.endpoints[0].fixedCos, 40);
  assert.equal(legacy.endpoints[1].fixedCos, undefined);
  assert.deepEqual(parseEvcIntent(legacy), legacy);
  assert.match(buildEvcCreateDraft(legacy).xml, /<fixed-cos>40<\/fixed-cos><fixed-color>green<\/fixed-color>/);
});

test('the XML draft rejects conflicting or unsupported QoS selections', () => {
  for (const [input, message] of [
    [{ device: DEVICE_392X, cfm: { enabled: false }, left: { fixedCos: '3', frameToCos: 'map1' } }, 'cannot be combined'],
    [{ device: DEVICE_392X, cfm: { enabled: false }, right: { mapPolicy: 'inner-tag' } }, 'only outer-tag and dscp'],
    [{ ...candidate, left: { fixedCos: '3', frameToCos: 'map1' } }, 'cannot both be applied'],
    [{ ...candidate, left: { mapPolicy: 'outer-tag' } }, 'map policy requires a fixed CoS or frame-to-CoS map'],
  ]) {
    const output = generate(input);
    assert.equal(buildEvcIntent(output), null, JSON.stringify(input));
    assert.ok(candidateIssues(output).some(issue => issue.includes(message)), JSON.stringify(input));
  }
  for (const input of [
    { ...candidate, left: { fixedCos: '3', mapPolicy: 'outer-tag' } },
    { ...candidate, left: { frameToCos: 'map1', mapPolicy: 'outer-tag' } },
    { device: DEVICE_392X, cfm: { enabled: false }, left: { fixedCos: '3' } },
  ]) assert.ok(buildEvcIntent(generate(input)), JSON.stringify(input));
});

test('392x logical-port mapping reaches CLI and the XML draft without changing flow-point mapping', () => {
  for (const policy of ['outer-tag', 'dscp']) {
    const output = generate({ device: DEVICE_392X, cfm: { enabled: false },
      left: { frameToCos: 'custom-map', mapPolicy: policy } });
    const intent = buildEvcIntent(output);
    assert.ok(intent);
    assert.deepEqual(intent.endpoints[0].logicalPortQos, { mapPolicy: policy, frameToCosMap: 'custom-map' });
    assert.deepEqual(parseEvcIntent(intent), intent);
    const xml = buildEvcCreateDraft(intent).xml;
    assert.match(xml, new RegExp(`<frame-to-cos-map-policy>${policy}</frame-to-cos-map-policy><frame-to-cos-map>custom-map</frame-to-cos-map>`));
    assert.ok(output.config.some(line => line.text === `logical-ports logical-port 1 frame-to-cos-map-policy ${policy}`));
    assert.ok(output.config.some(line => line.text === 'logical-ports logical-port 1 frame-to-cos-map custom-map'));
    const conflicting = structuredClone(intent);
    conflicting.endpoints[0].fixedCos = 8;
    assert.throws(() => parseEvcIntent(conflicting));
  }
});

test('3984 ENNI CoS selections reach both CLI and the XML draft', () => {
  for (const [qos, expectedMap] of [
    [{ fixedCos: '3', mapPolicy: 'outer-tag' }, 'fixed_24'],
    [{ frameToCos: 'custom-map', mapPolicy: 'dscp' }, 'custom-map'],
  ]) {
    const output = generate({ ...candidate, right: { role: 'ENNI', vlan: '200', ...qos } });
    const intent = buildEvcIntent(output);
    assert.ok(intent);
    assert.deepEqual(parseEvcIntent(intent), intent);
    const xml = buildEvcCreateDraft(intent).xml;
    assert.ok(xml.includes(`<map-policy>${qos.mapPolicy}</map-policy>`));
    assert.ok(xml.includes(`<frame-to-cos-map>${expectedMap}</frame-to-cos-map>`));
    assert.ok(output.config.some(line => line.text.includes(`map-policy ${qos.mapPolicy} frame-to-cos-map ${expectedMap}`)));
  }
});

test('each fixed CoS selection targets only the chosen endpoint on both device families', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const side of ['left', 'right']) {
    for (const fixedCos of FIXED_COS.filter(value => value !== '(disabled)')) {
      const input = { ...candidate, device,
        [side]: { ...(side === 'right' ? candidate.right : {}), fixedCos } };
      const intent = buildEvcIntent(generate(input));
      assert.ok(intent, `${device} ${side} CoS ${fixedCos}`);
      const xml = buildEvcCreateDraft(intent).xml;
      const selected = intent.endpoints[side === 'left' ? 0 : 1];
      const other = intent.endpoints[side === 'left' ? 1 : 0];
      if (device === DEVICE_392X) {
        assert.equal(selected.fixedCos, Number(fixedCos) * 8);
        assert.equal(other.fixedCos, undefined);
        const ports = xml.match(/<logical-port\s[^>]*>[\s\S]*?<\/logical-port>/g) ?? [];
        assert.equal(ports.length, 1);
        assert.ok(ports[0].includes(`<name>${selected.logicalPort}</name>`));
        assert.ok(ports[0].includes(`<fixed-cos>${Number(fixedCos) * 8}</fixed-cos>`));
      } else {
        assert.equal(selected.qos.frameToCosMap, `fixed_${Number(fixedCos) * 8}`);
        assert.equal(other.qos, undefined);
        const fps = xml.match(/<fp\b[^>]*>[\s\S]*?<\/fp>/g) ?? [];
        assert.equal(fps.length, 2);
        assert.ok(fps[side === 'left' ? 0 : 1].includes(`<frame-to-cos-map>fixed_${Number(fixedCos) * 8}</frame-to-cos-map>`));
        assert.doesNotMatch(fps[side === 'left' ? 1 : 0], /<frame-to-cos-map>/);
      }
    }
  }
});

test('supported frame-to-CoS policy selections target only the chosen endpoint', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const side of ['left', 'right']) {
    const policies = device === DEVICE_392X ? ['outer-tag', 'dscp'] : MAP_POLICIES;
    for (const mapPolicy of policies) {
      const input = { ...candidate, device,
        [side]: { ...(side === 'right' ? candidate.right : {}), frameToCos: 'example-map', mapPolicy } };
      const intent = buildEvcIntent(generate(input));
      assert.ok(intent, `${device} ${side} ${mapPolicy}`);
      const xml = buildEvcCreateDraft(intent).xml;
      const chosen = intent.endpoints[side === 'left' ? 0 : 1];
      const other = intent.endpoints[side === 'left' ? 1 : 0];
      if (device === DEVICE_392X) {
        assert.deepEqual(chosen.logicalPortQos, { mapPolicy, frameToCosMap: 'example-map' });
        assert.equal(other.logicalPortQos, undefined);
        const ports = xml.match(/<logical-port\s[^>]*>[\s\S]*?<\/logical-port>/g) ?? [];
        assert.equal(ports.length, 1);
        assert.ok(ports[0].includes(`<name>${chosen.logicalPort}</name>`));
        assert.ok(ports[0].includes(`<frame-to-cos-map-policy>${mapPolicy}</frame-to-cos-map-policy>`));
        assert.ok(ports[0].includes('<frame-to-cos-map>example-map</frame-to-cos-map>'));
      } else {
        assert.deepEqual(chosen.qos, { ...(mapPolicy === '(none)' ? {} : { mapPolicy }), frameToCosMap: 'example-map' });
        assert.equal(other.qos, undefined);
        const fps = xml.match(/<fp\b[^>]*>[\s\S]*?<\/fp>/g) ?? [];
        const chosenFp = fps[side === 'left' ? 0 : 1], otherFp = fps[side === 'left' ? 1 : 0];
        assert.ok(chosenFp.includes('<frame-to-cos-map>example-map</frame-to-cos-map>'));
        if (mapPolicy !== '(none)') assert.ok(chosenFp.includes(`<map-policy>${mapPolicy}</map-policy>`));
        else assert.doesNotMatch(chosenFp, /<map-policy>/);
        assert.doesNotMatch(otherFp, /<frame-to-cos-map>|<map-policy>/);
      }
    }
  }
});

test('the XML draft rejects non-default TPIDs unused by the selected transform', () => {
  for (const [input, message] of [
    [{ ...candidate, left: { ingressTpid: 'tpid-88a8' } }, 'selected ingress TPID'],
    [{ ...candidate, left: { egressTpid: 'tpid-9100' } }, 'selected egress TPID'],
    [{ ...candidate, right: { role: 'ENNI', vlan: '200', ingressTpid: 'tpid-88a8' } }, 'selected ingress TPID'],
    [{ device: DEVICE_392X, cfm: { enabled: false }, left: { ingressOp: 'stamp-vid-value', ingressTpid: 'tpid-88a8' } }, 'selected ingress TPID'],
  ]) {
    const output = generate(input);
    assert.equal(buildEvcIntent(output), null, JSON.stringify(input));
    assert.ok(candidateIssues(output).some(issue => issue.includes(message)), JSON.stringify(input));
  }
  assert.ok(buildEvcIntent(generate({ ...candidate, right: {
    role: 'ENNI', vlan: '200', egressTpid: 'tpid-88a8',
  } })));
});

test('draft intent refuses invalid inputs', () => {
  for (const input of [
    { ...candidate, right: { role: 'invalid' } },
    { device: DEVICE_392X, cfm: { enabled: false }, right: { vlan: '102' } },
    { ...candidate, serviceName: 'remote-fd' },
    { ...candidate, serviceName: 'default-vid-127' },
    { ...candidate, serviceName: 'a'.repeat(111) },
    { ...candidate, left: { port: '55' } },
  ]) assert.equal(buildEvcIntent(generate(input)), null, JSON.stringify(input));
});

test('all UNI and ENNI combinations produce valid intents for both device families', () => {
  for (const device of ['3931, 394x, 398x, 51xx, 81xx', DEVICE_392X]) {
    for (const leftRole of ['UNI', 'ENNI']) for (const rightRole of ['UNI', 'ENNI']) {
      const input = { device, cfm: { enabled: false },
        left: { role: leftRole, vlan: '101' }, right: { role: rightRole, vlan: rightRole === 'UNI' && leftRole === 'UNI' ? '101' : '200' } };
      const intent = buildEvcIntent(generate(input));
      assert.ok(intent, `${device} ${leftRole}-${rightRole}`);
      assert.equal(intent.shape, `${device === DEVICE_392X ? '3926' : '3984'} ${leftRole}-${rightRole}`);
      assert.deepEqual(parseEvcIntent(intent), intent);
      assert.ok(buildEvcCreateDraft(intent).xml.includes('<config'));
    }
  }
});

test('automatic transforms follow endpoint role and 392x FD VLAN matching', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const fdSvlan of ['83', '200']) {
    for (const leftRole of ['UNI', 'ENNI']) for (const rightRole of ['UNI', 'ENNI']) {
      const input = { device, fdSvlan, cfm: { enabled: false },
        left: { role: leftRole, vlan: leftRole === 'UNI' ? '101' : '200' },
        right: { role: rightRole, vlan: rightRole === 'UNI' ? '101' : '200' } };
      const intent = buildEvcIntent(generate(input));
      assert.ok(intent, `${device} ${leftRole}-${rightRole} FD ${fdSvlan}`);
      for (const [index, role] of [leftRole, rightRole].entries()) {
        const endpoint = intent.endpoints[index];
        const matches = role === 'ENNI' && fdSvlan === '200';
        const expected = device === DEVICE_392X
          ? role === 'UNI' ? ['push-vid', 'pop-type']
            : matches ? [null, null] : ['stamp-vid-value', 'stamp-vid-value']
          : role === 'UNI' ? [null, null] : ['pop-type', 'push-vid'];
        assert.deepEqual([endpoint.ingress?.operation ?? null, endpoint.egress?.operation ?? null], expected);
        if (endpoint.ingress && endpoint.ingress.operation !== 'pop-type') {
          assert.equal(endpoint.ingress.vlanId, Number(fdSvlan));
        }
        if (endpoint.egress && endpoint.egress.operation !== 'pop-type') {
          assert.equal(endpoint.egress.vlanId, 200);
        }
      }
      assert.deepEqual(parseEvcIntent(intent), intent);
      assert.ok(buildEvcCreateDraft(intent).xml.includes('<config'));
    }
  }
});

test('combined endpoint, QoS and SOAM settings stay bound across both device families', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const leftRole of ['UNI', 'ENNI']) {
    for (const rightRole of ['UNI', 'ENNI']) for (const selected of ['Left', 'Right']) {
      for (const tagged of [true, false]) {
        const endpoint = (role, side) => ({
          role, vlan: role === 'UNI' ? '101' : '200', mtu: side === 'left' ? '9100' : '9000',
          meter: `${side}-meter`, frameToCos: `${side}-map`, mapPolicy: 'dscp',
          cosToFrame: `${side}-c2f`, ...(role === 'UNI' ? { l2cp: true } : {}),
        });
        const input = {
          device, serviceName: 'combined-test', serviceType: 'ELINE', fdSvlan: '321', emitMtu: true,
          l2cpProfile: 'shared-l2cp', left: endpoint(leftRole, 'left'), right: endpoint(rightRole, 'right'),
          cfm: { enabled: true, dmm: true, slm: false, endpoint: selected, tagged,
            localMep: '4', remoteMep: '7', dmmSessionId: '23', dmmPriority: '5' },
        };
        const output = generate(input);
        const intent = buildEvcIntent(output);
        const context = `${device} ${leftRole}-${rightRole} ${selected} tagged=${tagged}`;
        assert.ok(intent, context);
        assert.deepEqual(parseEvcIntent(intent), intent, context);
        assert.equal(intent.forwardingDomain.mode, 'vpws');
        assert.equal(intent.forwardingDomain.l2cpProfile,
          leftRole === 'UNI' || rightRole === 'UNI' ? 'shared-l2cp' : undefined);
        assert.equal(intent.soam.flowPoint, intent.endpoints[selected === 'Left' ? 0 : 1].flowPoint);
        assert.equal(intent.soam.tagged === false, !tagged);
        assert.equal(intent.soam.measurements.dmmOptions.sessionId, 23);
        assert.equal(intent.soam.measurements.remoteMep, 7);
        const xml = buildEvcCreateDraft(intent).xml;
        const fps = xml.match(/<fp\b[^>]*>[\s\S]*?<\/fp>/g) ?? [];
        assert.equal(fps.length, 2, context);
        for (const [index, side] of ['left', 'right'].entries()) {
          assert.ok(fps[index].includes(`${side}-meter`), context);
          assert.ok(fps[index].includes(`${side}-c2f`), context);
          if (device === DEVICE_OTHER) assert.ok(fps[index].includes(`${side}-map`), context);
          else assert.equal(intent.endpoints[index].logicalPortQos.frameToCosMap, `${side}-map`, context);
          assert.equal(intent.endpoints[index].mtu, index === 0 ? 9100 : 9000);
        }
        assert.match(xml, /<session-id>23<\/session-id>/);
        assert.match(xml, /<remote-mep-id>7<\/remote-mep-id>/);
      }
    }
  }
});

test('the intent parser accepts generated candidate intents without changing them', () => {
  for (const input of [
    candidate,
    { ...candidate, left: { port: '1/1', vlan: '4094' }, right: { port: '2/2', role: 'ENNI', vlan: '1' } },
    { device: DEVICE_392X, cfm: { enabled: false }, fdSvlan: '4094', left: { vlan: '2' }, right: { vlan: '2' } },
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent);
    assert.deepEqual(parseEvcIntent(intent), intent);
  }
});

test('active service and endpoint Builder fields affect the create XML draft', () => {
  const serviceCases = {
    serviceName: [{}, { serviceName: 'service-2' }],
    device: [{}, { device: DEVICE_392X }],
    fdSvlan: [{ device: DEVICE_392X }, { fdSvlan: '84' }],
    serviceType: [{}, { serviceType: 'ELINE' }],
    emitMtu: [{}, { emitMtu: true }],
  };
  const sideCases = {
    role: [{}, { role: 'ENNI' }],
    port: [{}, { port: '3' }],
    lagName: [{ port: 'LAG', lagName: 'lag-a' }, { lagName: 'lag-b' }],
    vlan: [{}, { vlan: '102' }],
    allTags: [{}, { allTags: true }],
    untagged: [{}, { untagged: true }],
    l2cp: [{}, { l2cp: true }],
    meter: [{}, { meter: 'meter1' }],
    fixedCos: [{}, { fixedCos: '3' }],
    frameToCos: [{}, { frameToCos: 'map1' }],
    cosToFrame: [{}, { cosToFrame: 'map1' }],
    mapPolicy: [{ frameToCos: 'map1' }, { mapPolicy: 'dscp' }],
    pfg: [{}, { pfg: 'root' }],
    ingressOp: [{}, { ingressOp: 'push-vid' }],
    ingressTpid: [{ ingressOp: 'push-vid' }, { ingressTpid: 'tpid-88a8' }],
    egressOp: [{}, { egressOp: 'pop-type' }],
    egressTpid: [{ egressOp: 'push-vid' }, { egressTpid: 'tpid-88a8' }],
  };
  assert.deepEqual(Object.keys(serviceCases).sort(), SERVICE_FIELDS.map(field => field.path).sort());
  assert.deepEqual(Object.keys(sideCases).sort(), [...SIDE_BASIC, ...SIDE_ADVANCED].map(field => field.key).sort());
  const xml = input => {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent, JSON.stringify(input));
    assert.deepEqual(parseEvcIntent(intent), intent);
    return buildEvcCreateDraft(intent).xml;
  };
  for (const [field, [setup, change]] of Object.entries(serviceCases)) {
    const before = { ...candidate, ...setup };
    assert.notEqual(xml(before), xml({ ...before, ...change }), field);
  }
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const side of ['left', 'right']) {
    const other = side === 'left' ? 'right' : 'left';
    for (const [field, [setup, change]] of Object.entries(sideCases)) {
      const selectedSetup = { ...setup };
      if (device === DEVICE_392X && field === 'ingressOp') selectedSetup.ingressOp = 'no-op';
      if (device === DEVICE_392X && field === 'egressOp') selectedSetup.egressOp = 'no-op';
      if (device === DEVICE_392X && field === 'egressTpid') selectedSetup.egressOp = 'stamp-vid-value';
      const before = { device, cfm: { enabled: false }, [side]: selectedSetup,
        [other]: { role: 'ENNI', vlan: '200' } };
      const after = { ...before, [side]: { ...selectedSetup, ...change } };
      const context = `${device} ${side} ${field}`;
      if (device === DEVICE_392X && ['pfg', 'ingressTpid'].includes(field)) {
        assert.equal(buildEvcIntent(generate(after)), null, context);
      } else {
        assert.notEqual(xml(before), xml(after), context);
        const oldIntent = buildEvcIntent(generate(before));
        const newIntent = buildEvcIntent(generate(after));
        const index = side === 'left' ? 1 : 0;
        assert.deepEqual(newIntent.endpoints[index], oldIntent.endpoints[index], context);
      }
    }
  }
});

test('active basic and advanced SOAM Builder fields affect the create XML draft', () => {
  const cases = {
    endpoint: [{}, { endpoint: 'Right' }],
    localMep: [{}, { localMep: '4' }],
    remoteMep: [{}, { remoteMep: '7' }],
    dmm: [{}, { dmm: false }],
    slm: [{}, { slm: false }],
    maName: [{}, { maName: 'other-association' }],
    md: [{}, { md: 'md4' }],
    direction: [{}, { direction: 'Down' }],
    hwAccel: [{}, { hwAccel: true }],
    ccmInterval: [{}, { ccmInterval: '10s' }],
    ccmPriority: [{}, { ccmPriority: '5' }],
    lowestFault: [{}, { lowestFault: 'remote-rdi' }],
    tagged: [{}, { tagged: false }],
    dmmInterval: [{}, { dmmInterval: '10s' }],
    dmmPriority: [{}, { dmmPriority: '5' }],
    dmmFrameSize: [{}, { dmmFrameSize: '128' }],
    dmmTestId: [{}, { dmmTestId: '6' }],
    slmInterval: [{}, { slmInterval: '100ms' }],
    slmPriority: [{}, { slmPriority: '4' }],
    slmFrameSize: [{}, { slmFrameSize: '256' }],
    slmTestId: [{}, { slmTestId: '7' }],
  };
  assert.deepEqual(Object.keys(cases).sort(),
    [...CFM_BASIC, ...CFM_ADVANCED].map(field => field.path.slice('cfm.'.length)).sort());
  const xml = (device, cfm) => {
    const intent = buildEvcIntent(generate({ ...candidate, device, cfm }));
    assert.ok(intent, JSON.stringify(cfm));
    assert.deepEqual(parseEvcIntent(intent), intent);
    return buildEvcCreateDraft(intent).xml;
  };
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const endpoint of ['Left', 'Right']) {
    for (const [field, [setup, change]] of Object.entries(cases)) {
      const before = { enabled: true, dmm: true, slm: true, endpoint, ...setup };
      const selectedChange = field === 'endpoint' ? { endpoint: endpoint === 'Left' ? 'Right' : 'Left' } : change;
      assert.notEqual(xml(device, before), xml(device, { ...before, ...selectedChange }),
        `${device} ${endpoint} ${field}`);
    }
  }
});

test('CCM candidate binds the association and selected endpoint into the EVC intent', () => {
  for (const input of [
    { ...candidate, cfm: { enabled: true, dmm: false, slm: false } },
    { device: DEVICE_392X, cfm: { enabled: true, dmm: false, slm: false, endpoint: 'Right',
      localMep: '4', direction: 'Down', tagVlan: '102' } },
  ]) {
    const intent = buildEvcIntent(generate(input));
    assert.ok(intent?.soam);
    assert.equal(intent.soam.forwardingDomain, intent.forwardingDomain.name);
    assert.equal(intent.soam.flowPoint, intent.endpoints[input.cfm.endpoint === 'Right' ? 1 : 0].flowPoint);
    assert.deepEqual(parseEvcIntent(intent), intent);
  }
  for (const changed of [{ mepInterface: 'remote-fp7' }]) {
    const out = generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false, ...changed } });
    assert.equal(buildEvcIntent(out), null, JSON.stringify(changed));
    assert.ok(candidateIssues(out).length);
  }
});

test('CCM-only creation discovers remote MEPs without an unused remote ID', () => {
  const input = { ...candidate, cfm: { enabled: true, dmm: false, slm: false, remoteMep: '' } };
  const intent = buildEvcIntent(generate(input));
  assert.ok(intent?.soam);
  assert.equal(intent.soam.measurements, undefined);
  assert.equal(intent.soam.staticRemote, undefined);
  assert.deepEqual(parseEvcIntent(intent), intent);
  assert.doesNotMatch(buildEvcCreateDraft(intent).xml, /<remote-mep-config>|<remote-mep-id>/);
});

test('existing custom MD and MEP interface overrides do not configure shared prerequisites', () => {
  const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false,
    mdId: 'customer-md', mdLevel: '4', mepInterface: 'existing-fp' } }));
  assert.ok(intent);
  assert.equal(intent.soam.domain, 'customer-md');
  assert.equal(intent.soam.flowPoint, 'existing-fp');
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  assert.match(xml, /<id>customer-md<\/id>/);
  assert.match(xml, /<interface>existing-fp<\/interface>/);
  assert.doesNotMatch(xml, /<md-level>|<cfm-global-config>/);
});

test('one-time CFM setup errors do not block unrelated EVC XML drafts', () => {
  for (const cfm of [
    { enabled: false, mdLevel: '9', globalAdmin: 'invalid' },
    { enabled: true, dmm: false, slm: false, mdId: 'customer-md', mdLevel: '' },
    { enabled: true, dmm: false, slm: false, mdId: 'customer-md', mdLevel: '9' },
  ]) {
    const out = generate({ ...candidate, cfm });
    assert.ok(out.warnings.some(w => w.level === 'error'));
    const intent = buildEvcIntent(out);
    assert.ok(intent);
    assert.deepEqual(parseEvcIntent(intent), intent);
    const xml = buildEvcCreateDraft(intent).xml;
    assert.doesNotMatch(xml, /<md-level>|<cfm-global-config>/);
    if (cfm.enabled) assert.equal(intent.soam.domain, 'customer-md');
    else assert.equal(intent.soam, undefined);
  }
  const invalidDomain = generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false, mdId: 'bad name' } });
  assert.equal(buildEvcIntent(invalidDomain), null);
  const invalidMep = generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false, localMep: '0' } });
  assert.equal(buildEvcIntent(invalidMep), null);
});

test('association and continuity options flow from Builder through the the XML draft', () => {
  const cfm = { enabled: true, dmm: false, slm: false, ccmLossNum: '5',
    maMhf: 'explicit', maPermission: 'chassis-manage', mepAdmin: false, cciEnabled: false,
    fngAlarm: '250', fngReset: '1200' };
  const intent = buildEvcIntent(generate({ ...candidate, cfm }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const { xml } = buildEvcCreateDraft(intent);
  for (const field of ['<ccm-loss-num xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm">5</ccm-loss-num>',
    '<mhf-creation>explicit</mhf-creation>', '<id-permission>chassis-manage</id-permission>',
    '<administrative-state>false</administrative-state>', '<cci-enabled>false</cci-enabled>',
    '<fng-alarm-time>250</fng-alarm-time>', '<fng-reset-time>1200</fng-reset-time>']) {
    assert.ok(xml.includes(field), field);
  }
});

test('association wire names and static remote MEP reach the create request', () => {
  for (const [maNameType, maWireName, encoded] of [
    ['primary-vid', '123', '123'], ['uint16', '65535', '65535'],
    ['rfc2685-vpn-id', 'abcdefg', 'YWJjZGVmZw=='], ['character-string', 'other-name', 'other-name'],
  ]) {
    const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false,
      maNameType, maWireName, remoteMep: '9', staticRemoteMac: '02:00:00:00:00:09', staticRemoteAdmin: 'disable' } }));
    assert.ok(intent);
    assert.deepEqual(parseEvcIntent(intent), intent);
    const xml = buildEvcCreateDraft(intent).xml;
    for (const fragment of [`<name-type>${maNameType}</name-type>`, `<name>${encoded}</name>`,
      '<mep-id>9</mep-id>', '<mac-address>02:00:00:00:00:09</mac-address>', '<admin-state>disable</admin-state>']) {
      assert.ok(xml.includes(fragment), fragment);
    }
  }
});

test('CLI-safe colon names survive references and association serialization', () => {
  const intent = buildEvcIntent(generate({ ...candidate, l2cpProfile: 'profile:1',
    left: { port: 'LAG', lagName: 'lag:1', l2cp: true, meter: 'meter:1',
      frameToCos: 'map:1', cosToFrame: 'egress:1' },
    cfm: { enabled: true, dmm: false, slm: false, maName: 'assoc:1x' } }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  for (const fragment of ['<id>assoc:1x</id>', '<logical-port>lag:1</logical-port>',
    '<l2cp-profile>profile:1</l2cp-profile>', '<meter-profile>meter:1</meter-profile>',
    '<frame-to-cos-map>map:1</frame-to-cos-map>', '<cos-to-frame-map>egress:1</cos-to-frame-map>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('measurement interval and alignment settings flow through both session types', () => {
  const cfm = { enabled: true, dmm: true, slm: true,
    dmmMeasurementInterval: '30', dmmIntervalsStored: '64', dmmAlign: true, dmmAlignOffset: '100',
    slmMeasurementInterval: '20', slmIntervalsStored: '40', slmAlign: false, slmAlignOffset: '10' };
  const intent = buildEvcIntent(generate({ ...candidate, cfm }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  assert.deepEqual(intent.soam.measurements.dmmOptions,
    { measurementInterval: 30, intervalsStored: 64, align: true, alignOffset: 100 });
  assert.deepEqual(intent.soam.measurements.slmOptions,
    { measurementInterval: 20, intervalsStored: 40, align: false, alignOffset: 10 });
  const { xml } = buildEvcCreateDraft(intent);
  for (const fragment of ['<measurement-interval>30</measurement-interval>', '<number-intervals-stored>64</number-intervals-stored>',
    '<measurement-interval>20</measurement-interval>', '<number-intervals-stored>40</number-intervals-stored>',
    '<align-measurement-intervals>false</align-measurement-intervals>', '<align-measurement-offset>100</align-measurement-offset>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('measurement overrides, bins and availability fields reach the correct session', () => {
  const cfm = { enabled: true, dmm: true, slm: true,
    dmmSessionId: '23', dmmRemoteMep: '9', dmmVersion: 'Y.1731-2011', dmmMessagePeriod: '250',
    dmmFdBins: '4', dmmIfdvBins: '5', dmmFdrBins: '6',
    slmSessionId: '24', slmRemoteMep: '10', slmVersion: 'Y.1731-2011', slmMessagePeriod: '250.0',
    slmAvailabilityInterval: '30', slmFlrMeasurements: '20', slmFlrThreshold: '100',
    slmConsecutiveIntervals: '12', slmHighFlr: '3', slmForwardThreshold: '7', slmBackwardThreshold: '8' };
  const intent = buildEvcIntent(generate({ ...candidate, cfm }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  for (const fragment of ['<session-id>23</session-id>', '<session-id>24</session-id>',
    '<remote-mep-id>9</remote-mep-id>', '<remote-mep-id>10</remote-mep-id>',
    '<message-period>250</message-period>', '<message-period>250.0</message-period>',
    '<version>Y.1731-2011</version>', '<bins-per-fd-interval>4</bins-per-fd-interval>',
    '<bins-per-ifdv-interval>5</bins-per-ifdv-interval>', '<bins-per-fdr-interval>6</bins-per-fdr-interval>',
    '<availability-measurement-interval>30</availability-measurement-interval>',
    '<availability-number-consecutive-flr-measurements>20</availability-number-consecutive-flr-measurements>',
    '<availability-flr-threshold>100</availability-flr-threshold>',
    '<availability-number-consecutive-intervals>12</availability-number-consecutive-intervals>',
    '<availability-number-consecutive-high-flr>3</availability-number-consecutive-high-flr>',
    '<measured-fl-forward-threshold>7</measured-fl-forward-threshold>',
    '<measured-fl-backward-threshold>8</measured-fl-backward-threshold>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('measurement scheduling and DMM thresholds and profile references reach the session', () => {
  const cfm = { enabled: true, dmm: true, slm: true,
    dmmSessionType: 'on-demand', dmmStartType: 'relative', dmmStartTime: '100',
    dmmStopType: 'relative', dmmStopTime: '6000', dmmRepetition: '90000',
    dmmMaxDelayThreshold: '0', dmmAverageDelayThreshold: '11',
    dmmMaxIfdvThreshold: '12', dmmAverageIfdvThreshold: '13',
    dmmDelayProfile: 'delay:1', dmmIfdvProfile: 'ifdv', dmmFdrProfile: 'fdr',
    dmmAdvertisementProfile: 'advertisement',
    slmSessionType: 'on-demand', slmStartType: 'absolute', slmStartTime: '2027-01-01T00:00:00Z',
    slmStopType: 'absolute', slmStopTime: '2027-01-01T01:00:00Z' };
  const intent = buildEvcIntent(generate({ ...candidate, cfm }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  for (const fragment of ['<start-time>100</start-time>', '<stop-time>6000</stop-time>',
    '<repetition-period>90000</repetition-period>', '<start-time>2027-01-01T00:00:00Z</start-time>',
    '<stop-time>2027-01-01T01:00:00Z</stop-time>', '<max-frame-delay-two-way-threshold>0</max-frame-delay-two-way-threshold>',
    '<average-frame-delay-two-way-threshold>11</average-frame-delay-two-way-threshold>',
    '<max-inter-frame-delay-variation-two-way-threshold>12</max-inter-frame-delay-variation-two-way-threshold>',
    '<average-inter-frame-delay-variation-two-way-threshold>13</average-inter-frame-delay-variation-two-way-threshold>',
    '<delay-bins>delay:1</delay-bins>', '<ifdv-bins>ifdv</ifdv-bins>', '<fdr-bins>fdr</fdr-bins>',
    '<performance-advertisement-profile>advertisement</performance-advertisement-profile>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('measurement schedules reject impossible calendar dates in the Builder and intent parser', () => {
  for (const kind of ['dmm', 'slm']) for (const boundary of ['Start', 'Stop']) {
    const base = { enabled: true, dmm: kind === 'dmm', slm: kind === 'slm',
      [`${kind}SessionType`]: 'on-demand', [`${kind}${boundary}Type`]: 'absolute' };
    const date = '2028-02-29T12:00:00+02:00';
    const intent = buildEvcIntent(generate({ ...candidate, cfm: { ...base, [`${kind}${boundary}Time`]: date } }));
    assert.ok(intent);
    assert.ok(buildEvcCreateDraft(intent).xml.includes(`<${boundary.toLowerCase()}-time>${date}</${boundary.toLowerCase()}-time>`));
    for (const date of ['2027-02-31T12:00:00Z', '2100-02-29T12:00:00Z', '2028-04-31T12:00:00Z']) {
      const output = generate({ ...candidate, cfm: { ...base, [`${kind}${boundary}Time`]: date } });
      assert.ok(output.warnings.some(w => w.level === 'error' && w.field === `cfm.${kind}${boundary}Time`));
      assert.equal(buildEvcIntent(output), null);
      const forged = structuredClone(intent);
      forged.soam.measurements[`${kind}Options`][`${boundary.toLowerCase()}Time`] = date;
      assert.throws(() => buildEvcCreateDraft(forged), /Invalid measurement schedule/);
    }
  }
});

test('accelerated SLM omits inherited and hardware-fixed fields', () => {
  const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: true,
    slmAccelerate: 'true', slmTestId: '1', slmPriority: '5' } }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  assert.match(xml, /<accelerate>true<\/accelerate>/);
  assert.doesNotMatch(xml, /<priority>|<frame-size>|<test-id>/);
});

test('double-tagged CFM carries both VLAN tags and their marking fields', () => {
  const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false,
    tagCount: 'double', tagVlan: '102', tagTpid: 'tpid-88a8', tagPcp: 'pcp-3', tagDei: 'enabled',
    innerVlan: '103', innerTpid: 'tpid-9100', innerPcp: 'pcp-5', innerDei: 'disabled' } }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  const xml = buildEvcCreateDraft(intent).xml;
  for (const fragment of ['<tag>1</tag><tpid>tpid-88a8</tpid><pcp>pcp-3</pcp><dei>enabled</dei><vlanid>102</vlanid>',
    '<tag>2</tag><tpid>tpid-9100</tpid><pcp>pcp-5</pcp><dei>disabled</dei><vlanid>103</vlanid>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('CCM basic selections produce tagged or untagged MEP settings', () => {
  const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: false, slm: false,
    tagged: false, ccmInterval: '10s', ccmPriority: '5', lowestFault: 'remote-rdi', hwAccel: true } }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  assert.equal(intent.soam.tagged, false);
  assert.equal(intent.soam.vlanId, undefined);
  const xml = buildEvcCreateDraft(intent).xml;
  for (const fragment of ['<ccm-interval>10s</ccm-interval>', '<ccm-ltm-priority>5</ccm-ltm-priority>',
    '<lowest-fault-priority-defect>remote-rdi</lowest-fault-priority-defect>', '>true</accelerate>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
  assert.doesNotMatch(xml, /<l2-transform/);
  const legacy = buildEvcIntent(generate({ device: DEVICE_392X,
    cfm: { enabled: true, dmm: false, slm: false, hwAccel: true } }));
  assert.ok(legacy);
  assert.match(buildEvcCreateDraft(legacy).xml, /<accelerate[^>]*>true<\/accelerate>/);
});

test('CCM interval and priority selections reach the association and local MEP', () => {
  for (const device of [DEVICE_OTHER, DEVICE_392X]) for (const interval of CCM_INTERVALS) {
    for (const priority of PRIORITIES) {
      const intent = buildEvcIntent(generate({ ...candidate, device, cfm: {
        enabled: true, dmm: false, slm: false, ccmInterval: interval, ccmPriority: priority,
        hwAccel: ['3.33ms', '10ms'].includes(interval),
      } }));
      assert.ok(intent, `${device} ${interval} priority ${priority}`);
      const xml = buildEvcCreateDraft(intent).xml;
      assert.ok(xml.includes(`<ccm-interval>${interval === '3.33ms' ? '3.3ms' : interval}</ccm-interval>`));
      assert.ok(xml.includes(`<ccm-ltm-priority>${priority}</ccm-ltm-priority>`));
    }
  }
});

test('default measurements follow the basic checkboxes and reject unsupported advanced settings', () => {
  for (const [dmm, slm] of [[true, true], [true, false], [false, true], [false, false]]) {
    const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm, slm, remoteMep: '9' } }));
    assert.ok(intent);
    assert.deepEqual(intent.soam.measurements, dmm || slm ? { remoteMep: 9, dmm, slm } : undefined);
    assert.deepEqual(parseEvcIntent(intent), intent);
  }
  for (const changed of [{ dmmOperation: 'abort' }, { slmOperation: 'abort' }]) {
    const out = generate({ ...candidate, cfm: { enabled: true, ...changed } });
    assert.equal(buildEvcIntent(out), null);
    assert.ok(candidateIssues(out).length);
  }
});

for (const device of [DEVICE_OTHER, DEVICE_392X]) {
test(`active advanced SOAM selections reach the XML draft for ${device}`, () => {
  const base = { ...candidate, device, serviceName: 'sweep-service',
    cfm: { enabled: true, dmm: true, slm: true } };
  const draft = cfm => {
    const output = generate({ ...base, cfm });
    const intent = buildEvcIntent(output);
    return { output, xml: intent ? buildEvcCreateDraft(intent).xml : null };
  };
  let compared = 0;
  const exercised = new Set();
  const exercisedChoices = new Set();
  const outsideCreate = new Set(['globalAdmin', 'globalMapPolicy', 'mdNameType', 'mdWireName',
    'mdLevel', 'mdMhf', 'mdPermission', 'dmmOperation', 'slmOperation']);
  const examples = { token: 'profile-example', 'wire-name': 'wire-example', mac: '02:00:00:00:00:09',
    vlan: '222', 'session-id': '23', 'mep-id': '7', uint: '123', period: '250', 'dmm-period': '250',
    time: '2000' };
  for (const field of CFM_EXTRA_FIELDS) {
    const values = ['slmFlrMeasurements', 'slmConsecutiveIntervals'].includes(field.key) ? ['20']
      : field.options ? field.options.filter(value => value !== field.value)
      : field.type === 'check' ? [!field.value]
        : field.type === 'integer' ? [String(field.min), String(field.max)].filter(value => value !== field.value)
          : examples[field.type] ? [examples[field.type]] : [];
    for (const value of values) {
      const setup = { ...base.cfm };
      if (field.key === 'staticRemoteAdmin') setup.staticRemoteMac = '02:00:00:00:00:09';
      if (field.key.startsWith('inner')) setup.tagCount = 'double';
      if (field.key === 'slmAccelerate' && value === 'true') setup.slmTestId = '1';
      if (field.key === 'mepStatistics' && value === 'true') setup.hwAccel = true;
      if (field.key === 'mdId') setup.mdLevel = '3';
      if (field.key === 'maNameType' && ['primary-vid', 'uint16'].includes(value)) setup.maWireName = '123';
      if (field.key === 'maNameType' && value === 'rfc2685-vpn-id') setup.maWireName = 'YWJjZGVmZw==';
      if (field.key.endsWith('StartType') || field.key.endsWith('StopType')) {
        const prefix = field.section;
        const kind = field.key.endsWith('StartType') ? 'Start' : 'Stop';
        setup[`${prefix}SessionType`] = 'on-demand';
        setup[`${prefix}${kind}Time`] = value === 'absolute' ? '2027-01-01T00:00:00Z' : '1000';
      }
      if (field.type === 'time') {
        const prefix = field.section;
        const kind = field.key.endsWith('StartTime') ? 'Start' : 'Stop';
        setup[`${prefix}SessionType`] = 'on-demand';
        setup[`${prefix}${kind}Type`] = 'relative';
        setup[field.key] = '1000';
      }
      const before = draft(setup);
      const after = draft({ ...setup, [field.key]: value });
      if (!before.xml || !after.xml || !cfmOptionActive(after.output.input.cfm, field)) continue;
      assert.notEqual(after.xml, before.xml, `${field.key}=${value} was omitted`);
      if (field.command) {
        const session = field.section === 'dmm' ? 'delay-measurement-config'
          : field.section === 'slm' ? 'loss-measurement-config' : null;
        const scope = session
          ? after.xml.match(new RegExp(`<${session}\\b[^>]*>[\\s\\S]*?</${session}>`))?.[0]
          : after.xml;
        assert.ok(scope, `${field.key} session missing`);
        const elements = scope.matchAll(new RegExp(`<${field.command}(?:\\s[^>]*)?>([^<]*)</${field.command}>`, 'g'));
        assert.ok([...elements].some(match => match[1] === String(value)),
          `${field.key}=${value} missing from ${field.command}`);
      }
      compared++;
      exercised.add(field.key);
      if (field.options) exercisedChoices.add(`${field.key}=${value}`);
    }
  }
  assert.ok(compared >= 85, `Only ${compared} valid active changes were compared`);
  assert.deepEqual(CFM_EXTRA_FIELDS.map(field => field.key).filter(key => !outsideCreate.has(key) && !exercised.has(key)), []);
  const unexercisedChoices = CFM_EXTRA_FIELDS.filter(field => field.options && !outsideCreate.has(field.key))
    .flatMap(field => field.options.filter(value => value !== field.value)
      .map(value => `${field.key}=${value}`).filter(value => !exercisedChoices.has(value)));
  assert.deepEqual(unexercisedChoices, []);
});
}

test('DMM and SLM interval, priority, frame size and test ID reach the create request', () => {
  const intent = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true,
    dmmInterval: '10s', dmmPriority: '5', dmmFrameSize: '128', dmmTestId: '6',
    slmInterval: '100ms', slmPriority: '4', slmFrameSize: '256', slmTestId: '7' } }));
  assert.ok(intent);
  assert.deepEqual(parseEvcIntent(intent), intent);
  assert.deepEqual(intent.soam.measurements.dmmOptions, { interval: '10s', priority: 5, frameSize: 128, testId: 6 });
  assert.deepEqual(intent.soam.measurements.slmOptions, { interval: '100ms', priority: 4, frameSize: 256, testId: 7 });
  const xml = buildEvcCreateDraft(intent).xml;
  for (const field of ['<message-period>10000</message-period>', '<message-period>100.0</message-period>',
    '<frame-size>128</frame-size>', '<frame-size>256</frame-size>', '<test-id>6</test-id>', '<test-id>7</test-id>']) {
    assert.ok(xml.includes(field), field);
  }
});

test('measurement interval selections reach their own session without altering the other session', () => {
  const intervals = [
    ['10ms', '10'], ['100ms', '100'], ['1s', '1000'], ['10s', '10000'],
    ['1min', '60000'], ['10min', '600000'],
  ];
  for (const kind of ['dmm', 'slm']) {
    for (const [interval, period] of intervals) {
      const cfm = { enabled: true, dmm: true, slm: true,
        [`${kind}Interval`]: interval, [`${kind}MeasurementInterval`]: '30',
        ...(kind === 'slm' ? { slmMeasurementInterval: '600', slmAvailabilityInterval: '600',
          slmFlrMeasurements: interval === '10ms' ? '100' : '10', slmConsecutiveIntervals: '6' } : {}) };
      const intent = buildEvcIntent(generate({ ...candidate, cfm }));
      assert.ok(intent, `${kind} ${interval}`);
      const xml = buildEvcCreateDraft(intent).xml;
      const delay = xml.match(/<delay-measurement-config\b[^>]*>[\s\S]*?<\/delay-measurement-config>/)?.[0];
      const loss = xml.match(/<loss-measurement-config\b[^>]*>[\s\S]*?<\/loss-measurement-config>/)?.[0];
      assert.ok(delay && loss, `${kind} ${interval} sessions`);
      assert.match(kind === 'dmm' ? delay : loss,
        new RegExp(`<message-period>${period}${kind === 'slm' ? '\\.0' : ''}</message-period>`));
      assert.match(kind === 'dmm' ? loss : delay,
        new RegExp(`<message-period>1000${kind === 'dmm' ? '\\.0' : ''}</message-period>`));
    }
  }
  const slm = buildEvcIntent(generate({ ...candidate, cfm: { enabled: true, dmm: true, slm: true,
    slmInterval: '3.33ms', slmMeasurementInterval: '111', slmAvailabilityInterval: '111',
    slmFlrMeasurements: '1000' } }));
  assert.ok(slm);
  const xml = buildEvcCreateDraft(slm).xml;
  const loss = xml.match(/<loss-measurement-config\b[^>]*>[\s\S]*?<\/loss-measurement-config>/)?.[0];
  const delay = xml.match(/<delay-measurement-config\b[^>]*>[\s\S]*?<\/delay-measurement-config>/)?.[0];
  assert.ok(loss && delay);
  assert.match(loss, /<message-period>3\.33<\/message-period>/);
  assert.match(delay, /<message-period>1000<\/message-period>/);
});

test('DMM 3.33 ms is blocked unless overridden by a whole-millisecond period', () => {
  const cfm = { enabled: true, dmm: true, slm: false, dmmInterval: '3.33ms' };
  const out = generate({ ...candidate, cfm });
  assert.equal(buildEvcIntent(out), null);
  assert.ok(candidateIssues(out).some(issue => issue.includes('integer NETCONF model')));
  const override = buildEvcIntent(generate({ ...candidate, cfm: { ...cfm, dmmMessagePeriod: '10' } }));
  assert.ok(override);
  assert.match(buildEvcCreateDraft(override).xml, /<message-period>10<\/message-period>/);
});
