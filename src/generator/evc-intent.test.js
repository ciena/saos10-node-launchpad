import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEvcIntent } from './evc-intent.ts';

const intent3984 = {
  shape: '3984 UNI-ENNI',
  forwardingDomain: { name: 'service-1', description: 'service-1', mode: 'vpls' },
  classifiers: [{ name: 'CLASSIFIER_101', vlanId: 101 }, { name: 'CLASSIFIER_200', vlanId: 200 }],
  endpoints: [
    { side: 'left', flowPoint: 'fp1_service-1', logicalPort: '1', classifiers: ['CLASSIFIER_101'], ingress: null, egress: null },
    { side: 'right', flowPoint: 'fp2_service-1', logicalPort: '2', classifiers: ['CLASSIFIER_200'],
      ingress: { name: 'ingressPop', operation: 'pop-type' },
      egress: { name: 'egressPush200', operation: 'push-vid', tpid: 'tpid-8100', vlanId: 200 } },
  ],
};
const intent3926 = {
  shape: '3926 UNI-UNI',
  forwardingDomain: { name: 'service-1', description: 'service-1', mode: 'vpls', vlanId: 83 },
  classifiers: [{ name: 'CLASSIFIER_101', vlanId: 101 }],
  endpoints: ['left', 'right'].map((side, index) => ({
    side, flowPoint: `fp${index + 1}_service-1`, logicalPort: `${index + 1}`, classifiers: ['CLASSIFIER_101'],
    ingress: { name: 'ingressPush83', operation: 'push-vid', tpid: 'tpid-8100', vlanId: 83 },
    egress: { name: 'egressPop', operation: 'pop-type' },
  })),
};

test('accepts internally consistent candidate intent shapes', () => {
  for (const draft of [intent3984, intent3926]) assert.deepEqual(parseEvcIntent(draft), draft);
});

test('rejects forged names, unsupported ports, protected domains and extra fields', () => {
  const cases = [
    draft => { draft.forwardingDomain.name = 'remote-fd'; draft.forwardingDomain.description = 'remote-fd'; },
    draft => { draft.forwardingDomain.name = 'remote'; draft.forwardingDomain.description = 'remote'; },
    draft => { draft.forwardingDomain.description = 'different'; },
    draft => { draft.forwardingDomain.name = 'bad name'; },
    draft => { draft.endpoints[0].logicalPort = 'mgmtbr0'; },
    draft => { draft.endpoints[0].logicalPort = '55'; },
    draft => { draft.endpoints[1].logicalPort = '1'; },
    draft => { draft.endpoints[0].flowPoint = 'remote-fd'; },
    draft => { draft.endpoints[0].side = 'right'; },
    draft => { draft.classifiers[0].name = 'default-vid-127'; },
    draft => { draft.classifiers[0].vlanId = 4095; },
    draft => { draft.extra = true; },
    draft => { draft.endpoints[0].extra = true; },
    draft => { draft.forwardingDomain.vlanId = 83; },
  ];
  for (const mutate of cases) {
    const changed = structuredClone(intent3984);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed), undefined, JSON.stringify(changed));
  }
});

test('LAG endpoints require an explicit kind and a safe, unprotected name', () => {
  const lag = structuredClone(intent3984);
  lag.endpoints[0].logicalPort = 'LAG-A';
  lag.endpoints[0].logicalPortKind = 'lag';
  lag.endpoints[0].flowPoint = 'fpLAG-A_service-1';
  assert.deepEqual(parseEvcIntent(lag), lag);
  for (const mutate of [
    draft => { delete draft.endpoints[0].logicalPortKind; },
    draft => { draft.endpoints[0].logicalPort = 'mgmtbr0'; draft.endpoints[0].flowPoint = 'fpmgmtbr0_service-1'; },
    draft => { draft.endpoints[0].logicalPort = 'bad name'; draft.endpoints[0].flowPoint = 'fpbad name_service-1'; },
    draft => { draft.endpoints[1].logicalPort = 'lag-a'; draft.endpoints[1].logicalPortKind = 'lag';
      draft.endpoints[1].flowPoint = 'fplag-a_service-1'; },
  ]) {
    const changed = structuredClone(lag);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
});

test('MTU changes must include both valid logical-port values', () => {
  const changed = structuredClone(intent3984);
  changed.endpoints[0].mtu = 9000;
  assert.throws(() => parseEvcIntent(changed));
  changed.endpoints[1].mtu = 8000;
  assert.deepEqual(parseEvcIntent(changed), changed);
  changed.endpoints[0].mtu = 9801;
  assert.throws(() => parseEvcIntent(changed));
});

test('QoS shape enforces platform and PFG profile consistency', () => {
  const input = structuredClone(intent3984);
  input.endpoints[0].qos = { meterProfile: 'meter1', frameToCosMap: 'map1', mapPolicy: 'outer-tag', pfgGroup: 'root' };
  input.forwardingDomain.pfgProfile = 'default-pfg-profile';
  assert.deepEqual(parseEvcIntent(input), input);
  const enni = structuredClone(input);
  enni.endpoints[1].qos = { frameToCosMap: 'map1', mapPolicy: 'outer-tag' };
  assert.deepEqual(parseEvcIntent(enni), enni);
  for (const mutate of [
    draft => { delete draft.forwardingDomain.pfgProfile; },
    draft => { delete draft.endpoints[0].qos.frameToCosMap; },
    draft => { draft.endpoints[0].fixedCos = 8; },
  ]) {
    const changed = structuredClone(input);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
});

test('392x logical-port QoS enforces platform, policy and the fixed-versus-map choice', () => {
  const mapped = structuredClone(intent3926);
  mapped.endpoints[0].logicalPortQos = { mapPolicy: 'dscp', frameToCosMap: 'map1' };
  assert.deepEqual(parseEvcIntent(mapped), mapped);
  for (const mutate of [
    draft => { draft.endpoints[0].fixedCos = 8; },
    draft => { draft.endpoints[0].logicalPortQos.mapPolicy = 'inner-tag'; },
    draft => { draft.endpoints[0].logicalPortQos = {}; },
    draft => { draft.endpoints[0].qos = { frameToCosMap: 'map1' }; },
  ]) {
    const changed = structuredClone(mapped);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
  const wrongPlatform = structuredClone(intent3984);
  wrongPlatform.endpoints[0].logicalPortQos = mapped.endpoints[0].logicalPortQos;
  assert.throws(() => parseEvcIntent(wrongPlatform));
});

test('rejects inconsistent classifier references, duplicates and extra classifiers', () => {
  for (const mutate of [
    draft => { draft.classifiers.push(structuredClone(draft.classifiers[0])); },
    draft => { draft.classifiers.push({ name: 'CLASSIFIER_300', vlanId: 300 }); },
    draft => { draft.endpoints[0].classifiers = ['CLASSIFIER_300']; },
    draft => { draft.endpoints[1].classifiers.push('CLASSIFIER_101'); },
  ]) {
    const changed = structuredClone(intent3984);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
  const mismatched = structuredClone(intent3926);
  mismatched.classifiers.push({ name: 'CLASSIFIER_102', vlanId: 102 });
  mismatched.endpoints[1].classifiers = ['CLASSIFIER_102'];
  assert.throws(() => parseEvcIntent(mismatched), /inconsistent classifier/);
});

test('rejects malformed, overlapping or unordered VLAN ranges and mismatched UNI lists', () => {
  const base = structuredClone(intent3926);
  base.classifiers = [{ name: 'CLASSIFIER_101-103', vlanId: 101, vlanMax: 103 },
    { name: 'CLASSIFIER_200', vlanId: 200 }];
  for (const endpoint of base.endpoints) endpoint.classifiers = ['CLASSIFIER_101-103', 'CLASSIFIER_200'];
  assert.deepEqual(parseEvcIntent(base), base);
  for (const mutate of [
    draft => { draft.classifiers[0].vlanMax = 101; },
    draft => { draft.classifiers[0].name = 'CLASSIFIER_101-104'; },
    draft => { draft.classifiers[1] = { name: 'CLASSIFIER_104', vlanId: 104 };
      for (const endpoint of draft.endpoints) endpoint.classifiers[1] = 'CLASSIFIER_104'; },
    draft => { for (const endpoint of draft.endpoints) endpoint.classifiers.reverse(); },
    draft => { draft.endpoints[1].classifiers.pop(); },
    draft => { draft.endpoints[0].classifiers.push('CLASSIFIER_200'); },
  ]) {
    const changed = structuredClone(base);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
});

test('rejects malformed special classifier combinations and missing L2CP profile', () => {
  const base = structuredClone(intent3984);
  base.classifiers[0] = { name: 'CLASSIFIER_4097', kind: 'all-tags' };
  base.classifiers.push({ name: 'CLASSIFIER_4096', kind: 'untagged' },
    { name: 'CLASSIFIER_L2cp', kind: 'l2cp' });
  base.endpoints[0].classifiers = ['CLASSIFIER_4097', 'CLASSIFIER_4096', 'CLASSIFIER_L2cp'];
  base.forwardingDomain.l2cpProfile = 'FWD_ALL';
  assert.deepEqual(parseEvcIntent(base), base);
  for (const mutate of [
    draft => { delete draft.forwardingDomain.l2cpProfile; },
    draft => { draft.classifiers[0].kind = 'untagged'; },
    draft => { draft.endpoints[0].classifiers.reverse(); },
    draft => { draft.endpoints[1].classifiers = ['CLASSIFIER_4096', 'CLASSIFIER_200']; },
    draft => { draft.endpoints[0].classifiers = ['CLASSIFIER_L2cp']; },
  ]) {
    const changed = structuredClone(base);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed));
  }
});

test('rejects malformed or inconsistent transforms and wrong FD VLAN', () => {
  for (const [source, mutate] of [
    [intent3984, draft => { draft.endpoints[1].egress.vlanId = 201; }],
    [intent3984, draft => { draft.endpoints[1].egress.tpid = 'invalid'; }],
    [intent3926, draft => { draft.forwardingDomain.vlanId = 84; }],
    [intent3926, draft => { delete draft.forwardingDomain.vlanId; }],
    [intent3926, draft => { draft.endpoints[0].egress.name = 'wrong'; }],
    [intent3926, draft => { draft.endpoints[0].ingress.extra = 'delete'; }],
  ]) {
    const changed = structuredClone(source);
    mutate(changed);
    assert.throws(() => parseEvcIntent(changed), undefined, JSON.stringify(changed));
  }
});

test('SOAM permits an explicit flow point but rejects another FD or protected interface', () => {
  const base = { domain: 'md3', association: 'service-1', forwardingDomain: 'service-1',
    flowPoint: 'fp1_service-1', localMep: 1, direction: 'up', vlanId: 101 };
  assert.deepEqual(parseEvcIntent({ ...intent3984, soam: base }).soam, base);
  assert.equal(parseEvcIntent({ ...intent3984, soam: { ...base, flowPoint: 'fp9_other' } }).soam.flowPoint, 'fp9_other');
  for (const change of [{ forwardingDomain: 'other' }, { flowPoint: 'remote-fp7' }, { dmm: true }]) {
    assert.throws(() => parseEvcIntent({ ...intent3984, soam: { ...base, ...change } }));
  }
});
