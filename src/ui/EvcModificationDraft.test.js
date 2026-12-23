import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_392X } from '../generator/l2evc.js';
import { generate } from '../generator/legacy-fixtures.js';
import { buildEvcIntent } from './EvcCandidate.ts';
import { compareModificationDrafts } from '../generator/evc-modification-shape.ts';

const draft3984 = vlan => buildEvcIntent(generate({
  cfm: { enabled: false }, left: { vlan: String(vlan) }, right: { role: 'ENNI', vlan: '200' },
}));
const draft3926 = vlan => buildEvcIntent(generate({
  device: DEVICE_392X, cfm: { enabled: false },
  left: { vlan: String(vlan) }, right: { vlan: String(vlan) },
}));

test('compares the candidate 3984 UNI and both 3926 UNI classifier changes', () => {
  const before = draft3984(101), after = draft3984(102);
  assert.deepEqual(compareModificationDrafts(before, after).changes, [{
    side: 'left', flowPoint: 'fp1_test1', before: 'CLASSIFIER_101', after: 'CLASSIFIER_102',
  }]);
  const changes = compareModificationDrafts(draft3926(101), draft3926(102)).changes;
  assert.deepEqual(changes.map(item => [item.side, item.before, item.after]), [
    ['left', 'CLASSIFIER_101', 'CLASSIFIER_102'], ['right', 'CLASSIFIER_101', 'CLASSIFIER_102'],
  ]);
});

test('rejects no-op and changes outside the narrow classifier-reference shapes', () => {
  const before = draft3984(101);
  assert.match(compareModificationDrafts(before, before).error, /Change the candidate VLAN/);
  const cases = [
    after => { after.forwardingDomain.name = 'other'; },
    after => { after.shape = '3926 UNI-UNI'; },
    after => { after.endpoints[0].logicalPort = '3'; },
    after => { after.endpoints[1].egress.vlanId = 201; },
    after => { after.endpoints[1].classifiers = ['CLASSIFIER_201']; },
    after => { after.endpoints[0].mtu = 9000; },
    after => { after.endpoints[0].qos = { meterProfile: 'meter1' }; },
  ];
  for (const change of cases) {
    const after = structuredClone(draft3984(102));
    change(after);
    assert.ok(compareModificationDrafts(before, after).error);
  }
  const first = draft3926(101);
  const partial = structuredClone(draft3926(102));
  partial.endpoints[1].classifiers = ['CLASSIFIER_101'];
  assert.match(compareModificationDrafts(first, partial).error, /both UNI classifiers/);
});
