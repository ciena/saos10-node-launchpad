import { NETCONF_NS, parseXml, x } from '@node-net/netconf/core';
import { parseEvcIntent } from './evc-intent.ts';
import { buildSoamCreateDraft } from './soam-create-draft.ts';

const CLASSIFIER_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
const FD_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd';
const FP_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp';
const PORT_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port';
const create = { operation: { ns: NETCONF_NS, prefix: 'nc', value: 'create' } };
const merge = { operation: { ns: NETCONF_NS, prefix: 'nc', value: 'merge' } };
type Intent = ReturnType<typeof parseEvcIntent>;

function transform(direction: 'ingress' | 'egress', value: Intent['endpoints'][number]['ingress']) {
  if (!value) return null;
  return x(`${direction}-l2-transform`,
    x(`${direction}-name`, value.name),
    x('vlan-stack', x('tag', '1'),
      value.operation === 'pop-type' ? x('pop-type') : value.operation === 'push-vid'
        ? x('push-tpid', value.tpid) : value.tpid ? x('stamp-tpid', value.tpid) : null,
      value.operation === 'push-vid' ? x('push-vid', value.vlanId) : value.operation === 'stamp-vid-value'
        ? x('stamp-pcp', 'map') : null,
      value.operation === 'stamp-vid-value' ? x('stamp-vid-value', value.vlanId) : null));
}

// Offline preview only. This is not a transaction, validated edit or write authorization.
export function buildEvcCreateDraft(input: unknown) {
  const intent = parseEvcIntent(input);
  const fd = intent.forwardingDomain;
  const xml = x('config', { xmlns: NETCONF_NS },
    intent.endpoints.some(endpoint => endpoint.mtu !== undefined || endpoint.fixedCos !== undefined || endpoint.logicalPortQos !== undefined)
      ? x('logical-ports', { xmlns: PORT_NS }, ...intent.endpoints.filter(endpoint =>
        endpoint.mtu !== undefined || endpoint.fixedCos !== undefined || endpoint.logicalPortQos !== undefined).map(endpoint =>
        x('logical-port', merge, x('name', endpoint.logicalPort),
          endpoint.mtu === undefined ? null : x('mtu', endpoint.mtu),
          endpoint.fixedCos === undefined ? null : x('fixed-cos', endpoint.fixedCos),
          endpoint.fixedCos === undefined ? null : x('fixed-color', 'green'),
          endpoint.logicalPortQos?.mapPolicy === undefined ? null : x('frame-to-cos-map-policy', endpoint.logicalPortQos.mapPolicy),
          endpoint.logicalPortQos?.frameToCosMap === undefined ? null : x('frame-to-cos-map', endpoint.logicalPortQos.frameToCosMap)))) : null,
    x('classifiers', { xmlns: CLASSIFIER_NS }, ...intent.classifiers.map(classifier =>
      x('classifier', create, x('name', classifier.name),
        x('filter-entry', x('filter-parameter', 'vtag-stack'),
          'vlanId' in classifier ? x('vtags', x('tag', '1'), x('vlan-id', classifier.vlanId),
            classifier.vlanMax === undefined ? null : x('vlan-id-max', classifier.vlanMax))
            // YANG makes filter-entry "any" and "vtags" mutually exclusive.
            : classifier.kind === 'all-tags' ? x('vtags', x('tag', '1'))
              : classifier.kind === 'untagged' ? x('untagged-exclude-priority-tagged', 'true')
                : x('l2cp-exclude-priority-tagged', 'false'))))),
    x('fds', { xmlns: FD_NS },
      x('fd', create, x('name', fd.name), x('description', fd.description), x('mode', fd.mode),
        fd.vlanId === undefined ? null : x('vlan-id', fd.vlanId),
        fd.l2cpProfile === undefined ? null : x('l2cp-profile', fd.l2cpProfile),
        fd.pfgProfile === undefined ? null : x('pfg-profile', fd.pfgProfile))),
    x('fps', { xmlns: FP_NS }, ...intent.endpoints.map(endpoint =>
      x('fp', create, x('name', endpoint.flowPoint), x('fd-name', fd.name),
        x('logical-port', endpoint.logicalPort), x('classifier-list-precedence', '100'),
        x('stats-collection', 'on'), ...endpoint.classifiers.map(name => x('classifier-list', name)),
        endpoint.qos?.meterProfile === undefined ? null : x('meter-profile', endpoint.qos.meterProfile),
        endpoint.qos?.mapPolicy === undefined ? null : x('map-policy', endpoint.qos.mapPolicy),
        endpoint.qos?.frameToCosMap === undefined ? null : x('frame-to-cos-map', endpoint.qos.frameToCosMap),
        endpoint.qos?.cosToFrameMap === undefined ? null : x('cos-to-frame-map', endpoint.qos.cosToFrameMap),
        endpoint.qos?.pfgGroup === undefined ? null : x('pfg-group', endpoint.qos.pfgGroup),
        transform('ingress', endpoint.ingress), transform('egress', endpoint.egress)))),
    intent.soam ? parseXml(buildSoamCreateDraft(intent.soam).xml) : null,
  ).toString();
  return { intent, xml };
}

export function splitEvcCreateDraft(xml: string): string[] {
  const config = parseXml(xml);
  if (config.name !== 'config' || config.ns !== NETCONF_NS) throw new Error('Invalid EVC create config');
  const calls: string[] = [];
  for (const root of config.elements) {
    if (['logical-ports', 'classifiers', 'fds', 'fps'].includes(root.name)) {
      for (const item of root.elements) {
        calls.push(x('config', { xmlns: NETCONF_NS }, x(root.name, { xmlns: root.ns }, item)).toString());
      }
    } else if (root.name === 'maintenance-domain') {
      calls.push(x('config', { xmlns: NETCONF_NS }, root).toString());
    } else {
      throw new Error(`Unsupported EVC create element: ${root.name}`);
    }
  }
  if (!calls.length) throw new Error('Empty EVC create config');
  return calls;
}
