import test from 'node:test';
import assert from 'node:assert/strict';
import { NETCONF_NS, parseXml } from '@node-net/netconf';
import { buildEvcCreateDraft } from './evc-create-draft.ts';

const c = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
const d = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd';
const f = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp';
const endpoint = (port, side, classifier, ingress, egress) => ({
  side, flowPoint: `fp${port}_demo`, logicalPort: port, classifiers: [classifier], ingress, egress,
});
const push = (direction, vlanId) => ({ name: `${direction}Push${vlanId}`, operation: 'push-vid',
  tpid: 'tpid-8100', vlanId });
const pop = direction => ({ name: `${direction}Pop`, operation: 'pop-type' });
const inputs = [
  {
    shape: '3984 UNI-ENNI', forwardingDomain: { name: 'demo', description: 'demo', mode: 'vpls' },
    classifiers: [{ name: 'CLASSIFIER_101', vlanId: 101 }, { name: 'CLASSIFIER_200', vlanId: 200 }],
    endpoints: [endpoint('1', 'left', 'CLASSIFIER_101', null, null),
      endpoint('2', 'right', 'CLASSIFIER_200', pop('ingress'), push('egress', 200))],
  },
  {
    shape: '3926 UNI-UNI', forwardingDomain: { name: 'demo', description: 'demo', mode: 'vpls', vlanId: 83 },
    classifiers: [{ name: 'CLASSIFIER_101', vlanId: 101 }],
    endpoints: [endpoint('1', 'left', 'CLASSIFIER_101', push('ingress', 83), pop('egress')),
      endpoint('2', 'right', 'CLASSIFIER_101', push('ingress', 83), pop('egress'))],
  },
];

const child = (node, name, ns) => {
  const found = node.childrenNamed(name, ns);
  assert.equal(found.length, 1, `${name} must appear once`);
  return found[0];
};
const text = (node, name, ns) => child(node, name, ns).text();

test('create preview contains each intended object and explicit create operations', () => {
  for (const input of inputs) {
    const { intent, xml } = buildEvcCreateDraft(input);
    assert.deepEqual(intent, input);
    const root = parseXml(xml);
    assert.equal(root.name, 'config');
    assert.equal(root.ns, NETCONF_NS);
    assert.equal(root.elements.length, 3);
    const classifiers = child(root, 'classifiers', c).childrenNamed('classifier', c);
    const domains = child(root, 'fds', d).childrenNamed('fd', d);
    const fps = child(root, 'fps', f).childrenNamed('fp', f);
    assert.equal(classifiers.length, input.classifiers.length);
    assert.equal(domains.length, 1);
    assert.equal(fps.length, 2);
    for (const item of [...classifiers, ...domains, ...fps]) {
      assert.deepEqual(item.attributes.map(attr => [attr.ns, attr.name, attr.value]),
        [[NETCONF_NS, 'operation', 'create']]);
    }
    classifiers.forEach((classifier, index) => {
      const expected = input.classifiers[index];
      assert.equal(text(classifier, 'name', c), expected.name);
      const filter = child(classifier, 'filter-entry', c);
      const parameter = child(filter, 'filter-parameter', c);
      assert.equal(parameter.text(), 'vtag-stack');
      assert.equal(parameter.lookupNamespace(''), c);
      const tag = child(filter, 'vtags', c);
      assert.equal(text(tag, 'tag', c), '1');
      assert.equal(text(tag, 'vlan-id', c), String(expected.vlanId));
    });
    const domain = domains[0];
    assert.equal(text(domain, 'name', d), 'demo');
    assert.equal(text(domain, 'description', d), 'demo');
    assert.equal(text(domain, 'mode', d), 'vpls');
    assert.equal(domain.child('vlan-id', d)?.text(), input.forwardingDomain.vlanId?.toString());
    fps.forEach((fp, index) => {
      const expected = input.endpoints[index];
      for (const [field, value] of [['name', expected.flowPoint], ['fd-name', 'demo'],
        ['logical-port', expected.logicalPort], ['classifier-list-precedence', '100'],
        ['stats-collection', 'on'], ['classifier-list', expected.classifiers[0]]]) {
        assert.equal(text(fp, field, f), value);
      }
      for (const direction of ['ingress', 'egress']) {
        const transform = fp.child(`${direction}-l2-transform`, f);
        const expectedTransform = expected[direction];
        if (!expectedTransform) { assert.equal(transform, undefined); continue; }
        assert.ok(transform);
        assert.equal(text(transform, `${direction}-name`, f), expectedTransform.name);
        const stack = child(transform, 'vlan-stack', f);
        assert.equal(text(stack, 'tag', f), '1');
        if (expectedTransform.operation === 'pop-type') {
          assert.equal(child(stack, 'pop-type', f).text(), '');
          assert.equal(stack.child('push-vid', f), undefined);
        } else {
          assert.equal(text(stack, 'push-tpid', f), expectedTransform.tpid);
          assert.equal(text(stack, 'push-vid', f), String(expectedTransform.vlanId));
          assert.equal(stack.child('pop-type', f), undefined);
        }
      }
    });
  }
});

test('create preview refuses altered and protected intents', () => {
  const invalid = structuredClone(inputs[0]);
  invalid.endpoints[1].egress.vlanId = 999;
  assert.throws(() => buildEvcCreateDraft(invalid), /unsupported transforms/);
  invalid.forwardingDomain.name = 'remote-fd';
  assert.throws(() => buildEvcCreateDraft(invalid), /supported draft shape/);
});
