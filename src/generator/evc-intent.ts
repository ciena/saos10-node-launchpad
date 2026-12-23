import { z } from 'zod';
import { soamSchema } from './soam-create-draft.ts';

const vlan = z.number().int().min(1).max(4094);
const name = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(110);
const referenceName = z.string().regex(/^[A-Za-z0-9_.:-]+$/).max(110);
const tpid = z.enum(['tpid-8100', 'tpid-88a8', 'tpid-9100']);
const port = z.string().refine(value =>
  /^(?:[1-9]|[1-4][0-9]|5[0-4])$/.test(value) || /^(?:1|2)\/(?:1|2)$/.test(value));
const transform = z.union([
  z.strictObject({ name: z.string().min(1).max(128), operation: z.literal('pop-type') }),
  z.strictObject({ name: z.string().min(1).max(128), operation: z.literal('push-vid'),
    tpid, vlanId: vlan }),
  z.strictObject({ name: z.string().min(1).max(128), operation: z.literal('stamp-vid-value'),
    tpid: tpid.optional(), vlanId: vlan }),
  z.null(),
]);
const endpoint = z.strictObject({
  side: z.enum(['left', 'right']),
  flowPoint: z.string().min(1).max(128),
  logicalPort: z.string().min(1).max(110),
  logicalPortKind: z.literal('lag').optional(),
  mtu: z.number().int().min(1).max(9800).optional(),
  fixedCos: z.number().int().min(0).max(56).multipleOf(8).optional(),
  logicalPortQos: z.strictObject({
    mapPolicy: z.enum(['outer-tag', 'dscp']).optional(),
    frameToCosMap: referenceName.optional(),
  }).refine(value => Object.keys(value).length > 0).optional(),
  qos: z.strictObject({
    meterProfile: referenceName.optional(),
    mapPolicy: z.enum(['outer-tag', 'inner-tag', 'mpls-tc', 'dscp-mpls-tc', 'dscp']).optional(),
    frameToCosMap: referenceName.optional(),
    cosToFrameMap: referenceName.optional(),
    pfgGroup: z.enum(['root', 'leaf']).optional(),
  }).refine(value => Object.keys(value).length > 0).optional(),
  classifiers: z.array(z.string().min(1).max(128)).min(1).max(4094),
  ingress: transform,
  egress: transform,
});
const classifier = z.union([
  z.strictObject({ name: z.string().min(1).max(128), vlanId: vlan, vlanMax: vlan.optional() }),
  z.strictObject({ name: z.literal('CLASSIFIER_4097'), kind: z.literal('all-tags') }),
  z.strictObject({ name: z.literal('CLASSIFIER_4096'), kind: z.literal('untagged') }),
  z.strictObject({ name: z.literal('CLASSIFIER_L2cp'), kind: z.literal('l2cp') }),
]);
const intentSchema = z.strictObject({
  shape: z.enum(['3984 UNI-UNI', '3984 UNI-ENNI', '3984 ENNI-UNI', '3984 ENNI-ENNI',
    '3926 UNI-UNI', '3926 UNI-ENNI', '3926 ENNI-UNI', '3926 ENNI-ENNI']),
  forwardingDomain: z.strictObject({ name, description: name, mode: z.enum(['vpls', 'vpws']),
    vlanId: vlan.optional(), l2cpProfile: referenceName.optional(), pfgProfile: z.literal('default-pfg-profile').optional() }),
  classifiers: z.array(classifier).min(1).max(4097),
  endpoints: z.tuple([endpoint, endpoint]),
  soam: soamSchema.optional(),
});

// Validates the draft's internal shape only. It is not target validation or write authorization.
export function parseEvcIntent(input: unknown) {
  const intent = intentSchema.parse(input);
  const fd = intent.forwardingDomain;
  const [left, right] = intent.endpoints;
  const is392 = intent.shape.startsWith('3926 ');
  const [leftRole, rightRole] = intent.shape.split(' ')[1].split('-');
  const protectedNames = new Set(['remote', 'remote-fd', 'mgmtbr0', 'default-vid-127']);
  const classifiers = new Map(intent.classifiers.map(item => [item.name, item]));
  if (protectedNames.has(fd.name.toLowerCase()) || fd.description !== fd.name
    || (is392 ? fd.vlanId === undefined : fd.vlanId !== undefined)
    || left.side !== 'left' || right.side !== 'right' || left.logicalPort.toLowerCase() === right.logicalPort.toLowerCase()
    || ((left.mtu === undefined) !== (right.mtu === undefined))
    || classifiers.size !== intent.classifiers.length
    || intent.classifiers.some(item => 'vlanId' in item && ((item.vlanMax !== undefined && item.vlanMax <= item.vlanId)
      || item.name !== `CLASSIFIER_${item.vlanId}${item.vlanMax === undefined ? '' : `-${item.vlanMax}`}`))
    || classifiers.has('CLASSIFIER_L2cp') !== (fd.l2cpProfile !== undefined)
    || intent.endpoints.some(item => item.qos?.pfgGroup !== undefined) !== (fd.pfgProfile !== undefined)
    || intent.endpoints.some(item =>
      item.flowPoint !== `fp${item.logicalPort.replace(/\//g, '_')}_${fd.name}`
      || (item.logicalPortKind === 'lag' ? !referenceName.safeParse(item.logicalPort).success : !port.safeParse(item.logicalPort).success)
      || protectedNames.has(item.logicalPort.toLowerCase())
      || (!is392 && item.fixedCos !== undefined)
      || (!is392 && item.logicalPortQos !== undefined)
      || (item.fixedCos !== undefined && item.logicalPortQos !== undefined)
      || (item.qos?.mapPolicy !== undefined && item.qos.frameToCosMap === undefined)
      || (is392 && (item.qos?.frameToCosMap !== undefined || item.qos?.mapPolicy !== undefined))
      || (is392 && item.qos?.pfgGroup !== undefined)
      || item.classifiers.some(name => !classifiers.has(name)))) {
    throw new Error('EVC intent does not match the supported draft shape');
  }
  const references = intent.endpoints.flatMap(item => item.classifiers);
  const withoutL2cp = (values: string[]) => values.filter(name => name !== 'CLASSIFIER_L2cp');
  if (classifiers.size !== new Set(references).size
    || (leftRole === 'UNI' && rightRole === 'UNI'
      && JSON.stringify(withoutL2cp(left.classifiers)) !== JSON.stringify(withoutL2cp(right.classifiers)))
    || (leftRole === 'ENNI' && left.classifiers.some(name => name === 'CLASSIFIER_4096' || name === 'CLASSIFIER_4097'))
    || (rightRole === 'ENNI' && right.classifiers.some(name => name === 'CLASSIFIER_4096' || name === 'CLASSIFIER_4097'))
    || intent.endpoints.some(item => {
      const selected = item.classifiers.map(name => classifiers.get(name)!);
      if (new Set(item.classifiers).size !== item.classifiers.length) return true;
      const tagged = selected.filter(value => 'vlanId' in value);
      const special = selected.filter(value => 'kind' in value);
      if (!tagged.length && !special.some(value => value.kind === 'all-tags' || value.kind === 'untagged')) return true;
      if (tagged.length && special.some(value => value.kind !== 'l2cp')) return true;
      if (special.map(value => value.kind).join(',') !==
        ['all-tags', 'untagged', 'l2cp'].filter(kind => special.some(value => value.kind === kind)).join(',')) return true;
      if (special.length && selected.slice(-special.length).some(value => !('kind' in value))) return true;
      return tagged.some((value, index) => index > 0
        && value.vlanId <= (tagged[index - 1].vlanMax ?? tagged[index - 1].vlanId) + 1);
    })) {
    throw new Error('EVC intent has inconsistent classifier references');
  }
  for (const endpoint of intent.endpoints) {
    for (const direction of ['ingress', 'egress'] as const) {
      const value = endpoint[direction];
      if (!value) continue;
      const expectedName = value.operation === 'pop-type' ? `${direction}Pop`
        : `${direction}${value.operation === 'push-vid' ? 'Push' : 'Stamp'}${value.vlanId}`;
      const tagged = endpoint.classifiers.map(name => classifiers.get(name)!).filter(value => 'vlanId' in value);
      if (value.name !== expectedName
        || (value.operation !== 'pop-type' && direction === 'egress'
          && tagged.length > 0 && (tagged.length !== 1 || tagged[0].vlanMax !== undefined || value.vlanId !== tagged[0].vlanId))
        || (value.operation !== 'pop-type' && direction === 'ingress' && is392 && value.vlanId !== fd.vlanId)
        || (is392 && direction === 'egress' && value.operation === 'push-vid')
        || (is392 && direction === 'ingress' && value.operation === 'push-vid' && value.tpid !== 'tpid-8100')
        || (value.operation === 'stamp-vid-value' && (is392 && direction === 'ingress' ? value.tpid !== undefined : !value.tpid))) {
        throw new Error('EVC intent has unsupported transforms');
      }
    }
  }
  if (intent.soam && intent.soam.forwardingDomain !== fd.name) {
    throw new Error('SOAM must reference the EVC forwarding domain');
  }
  return intent;
}
