import { PLATFORMS } from './l3ip.js';
import { xmlSection } from './xml-output.js';

const NETCONF = 'urn:ietf:params:xml:ns:netconf:base:1.0';
const INTERFACES = 'http://openconfig.net/yang/interfaces';
const IF_AUGMENT = 'http://ciena.com/ns/yang/ciena-openconfig-interfaces';
const IP = 'http://ciena.com/ns/yang/ciena-openconfig-if-ip';
const UNDERLAY = 'http://ciena.com/ns/yang/ciena-underlay-binding';
const CLASSIFIER = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
const FD = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd';
const FP = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp';
const protectedNames = new Set(['remote', 'mgmtbr0']);

function supportedRouted(out) {
  const v = out.input;
  const supported392 = v.platform === PLATFORMS[0]
    && ((v.protocol === 'IPv4' && Number(v.prefix) >= 17 && Number(v.prefix) <= 31)
      || (Number(v.vlan) > 0 && !v.ipv6LinkLocal
        && ((v.protocol === 'IPv6' && Number(v.ipv6Prefix) >= 62 && Number(v.ipv6Prefix) <= 127)
          || (v.protocol === 'IPv4 & IPv6' && Number(v.prefix) === 30 && Number(v.ipv6Prefix) === 64))))
    && !v.qinq
    && Number(v.mtu) === 1500
    && (v.tpid === '8100' || (Number(v.vlan) > 0 && v.tpid === '88a8'))
    && (Number(v.priority) === 7 || (Number(v.vlan) > 0
      && Number(v.priority) >= 0 && Number(v.priority) <= 6))
    && v.networkType === 'point-to-point';
  const supported398 = v.platform === PLATFORMS[1]
    && ((v.protocol === 'IPv4' && Number(v.prefix) >= 18 && Number(v.prefix) <= 31)
      || (v.protocol === 'IPv4 & IPv6' && Number(v.prefix) === 31
        && Number(v.ipv6Prefix) === 64)
      || (v.protocol === 'IPv6' && Number(v.ipv6Prefix) === 64))
    && (Number(v.vlan) > 0 || (v.protocol === 'IPv4' && Number(v.prefix) === 30 && Number(v.mtu) === 1500))
    && (!v.qinq || (v.protocol === 'IPv4' && Number(v.prefix) === 30 && Number(v.mtu) === 1500))
    && (Number(v.mtu) === 1500
      || (v.protocol === 'IPv4' && Number(v.prefix) === 30 && Number(v.mtu) === 9000))
    && ((Number(v.priority) === 7 && v.tpid === '8100')
      || (v.protocol === 'IPv4' && Number(v.prefix) === 30 && Number(v.mtu) === 1500
        && Number(v.vlan) > 0 && v.networkType === 'point-to-point'
        && ((v.tpid === '8100' && Number(v.priority) >= 0 && Number(v.priority) <= 7)
          || (!v.qinq && Number(v.priority) === 3 && v.tpid === '88a8'))))
    && (v.networkType === 'point-to-point'
      || (v.networkType === 'broadcast' && v.protocol === 'IPv4'
        && Number(v.prefix) === 30 && Number(v.vlan) > 0 && !v.qinq
        && Number(v.mtu) === 1500 && Number(v.priority) === 7 && v.tpid === '8100'));
  return !out.errors.length && v.role === 'Data' && (supported392 || supported398)
    && /^[1-9][0-9]*$/.test(v.port) && !protectedNames.has(v.name.toLowerCase());
}

function routedOperations(out, remove) {
  const v = out.input;
  const vlan = Number(v.vlan);
  const classifier = v.qinq ? `CLASSIFIER_${vlan}:${Number(v.innerVlan)}` : `CLASSIFIER_${vlan || 4096}`;
  const fd = `fd_${v.name}`;
  const fp = `fp${v.port}_${v.name}`;
  const iface = `int_${v.name}`;
  const is392 = v.platform === PLATFORMS[0];
  const edits = remove ? [
    `<fps xmlns="${FP}"><fp nc:operation="delete"><name>${fp}</name></fp></fps>`,
    `<interfaces xmlns="${INTERFACES}"><interface nc:operation="delete"><name>${iface}</name></interface></interfaces>`,
    `<fds xmlns="${FD}"><fd nc:operation="delete"><name>${fd}</name></fd></fds>`,
    `<classifiers xmlns="${CLASSIFIER}"><classifier nc:operation="delete"><name>${classifier}</name></classifier></classifiers>`,
  ] : [
    `<classifiers xmlns="${CLASSIFIER}"><classifier><name>${classifier}</name><filter-entry><filter-parameter>vtag-stack</filter-parameter>${vlan === 0 ? '<untagged-exclude-priority-tagged>true</untagged-exclude-priority-tagged>' : `<vtags><tag>1</tag><vlan-id>${vlan}</vlan-id></vtags>${v.qinq ? `<vtags><tag>2</tag><vlan-id>${Number(v.innerVlan)}</vlan-id></vtags>` : ''}`}</filter-entry></classifier></classifiers>`,
    `<fds xmlns="${FD}"><fd><name>${fd}</name><mode>vpls</mode>${is392 && vlan > 0 ? `<vlan-id>${vlan}</vlan-id><initiate-l2-transform><vlan-stack><tag>1</tag>${Number(v.priority) < 7 ? `<push-pcp>pcp-${Number(v.priority)}</push-pcp>` : ''}${v.tpid === '88a8' ? '<push-tpid>tpid-88a8</push-tpid>' : ''}<push-vid>${vlan}</push-vid></vlan-stack></initiate-l2-transform>` : v.qinq ? `<initiate-l2-transform><vlan-stack><tag>1</tag><push-tpid>tpid-8100</push-tpid>${Number(v.priority) < 7 ? `<push-pcp>pcp-${Number(v.priority)}</push-pcp>` : ''}<push-vid>${Number(v.innerVlan)}</push-vid></vlan-stack></initiate-l2-transform>` : ''}</fd></fds>`,
    `<interfaces xmlns="${INTERFACES}"><interface><name>${iface}</name><config><name>${iface}</name>${Number(v.mtu) === 1500 ? '' : `<mtu>${Number(v.mtu)}</mtu>`}<admin-status xmlns="${IF_AUGMENT}">true</admin-status>${v.networkType === 'point-to-point' ? `<type xmlns="${IF_AUGMENT}">point-to-point</type>` : ''}<underlay-binding xmlns="${UNDERLAY}"><config><fd>${fd}</fd></config></underlay-binding></config>${v.protocol !== 'IPv6' ? `<ipv4 xmlns="${IP}"><addresses><address><ip>${v.address}</ip><config><ip>${v.address}</ip><prefix-length>${Number(v.prefix)}</prefix-length></config></address></addresses></ipv4>` : ''}${v.protocol !== 'IPv4' ? `<ipv6 xmlns="${IP}"><addresses><address><ip>${v.ipv6Address}</ip><config><ip>${v.ipv6Address}</ip><prefix-length>${Number(v.ipv6Prefix)}</prefix-length></config></address>${v.ipv6LinkLocal ? `<link-local><address>${v.ipv6LinkLocal}</address></link-local>` : ''}</addresses></ipv6>` : ''}</interface></interfaces>`,
    `<fps xmlns="${FP}"><fp><name>${fp}</name><fd-name>${fd}</fd-name><logical-port>${v.port}</logical-port><classifier-list-precedence>7</classifier-list-precedence><stats-collection>on</stats-collection><classifier-list>${classifier}</classifier-list>${vlan === 0 || is392 ? '' : `<ingress-l2-transform><ingress-name>pop${vlan}</ingress-name><vlan-stack><tag>1</tag><pop-type/></vlan-stack></ingress-l2-transform><egress-l2-transform><egress-name>push${vlan}</egress-name><vlan-stack><tag>1</tag><push-tpid>tpid-${v.tpid}</push-tpid>${Number(v.priority) < 7 ? `<push-pcp>pcp-${Number(v.priority)}</push-pcp>` : ''}<push-vid>${vlan}</push-vid></vlan-stack></egress-l2-transform>`}</fp></fps>`,
  ];
  const warning = remove
    ? `INCOMPLETE: ordered non-atomic deletes; tested only on ${is392 ? '3926v2' : '3984'} SAOS 10.12.00-0228. Confirm ownership and dependencies. The classifier may be shared; deleting it can affect other services. An absent object fails and leaves partial changes.`
    : `INCOMPLETE: ordered non-atomic merges; tested only on ${is392 ? '3926v2' : '3984'} SAOS 10.12.00-0228 with new objects. Verify target, ownership and dependencies. Existing objects and shared classifiers may be modified; a failure leaves partial changes.`;
  return { title: `Routed interface ${remove ? 'removal' : 'configuration'} - SAOS10 XML`, format: 'XML', incomplete: true,
    blocks: edits.map((edit, index) => [
      `<!-- ${warning}${!remove && index === 0 ? ' This shared classifier merge can modify an existing classifier. Compare its complete configuration and references before applying; skip only if compatible, and inspect any error.' : ''}${!remove && index === 2 && v.networkType === 'broadcast' ? ' The broadcast type is implicit; merging into an existing interface may retain a different type.' : ''}${!remove && index === 3 && Number(v.priority) < 7 && v.tpid === '8100' ? ' PCP values 0-7 were tested for single-tag IPv4 /30 point-to-point at MTU 1500; forwarding was not tested.' : ''} Operation ${index + 1}/${edits.length}. -->`,
      `<rpc xmlns="${NETCONF}" xmlns:nc="${NETCONF}" message-id="${index + 1}">`,
      `  <edit-config><target><running/></target><default-operation>${remove ? 'none' : 'merge'}</default-operation>${remove ? '' : '<test-option>test-then-set</test-option>'}`,
      `    <config>${edit}</config>`,
      '  </edit-config>',
      '</rpc>',
    ].join('\n')) };
}

function supportedLoopback(out) {
  const v = out.input;
  return !out.errors.length && (v.platform === PLATFORMS[1]
      || (v.platform === PLATFORMS[0] && ['IPv4', 'IPv6'].includes(v.protocol))) && v.role === 'Data'
    && (v.protocol === 'IPv6' || Number(v.prefix) === 32)
    && (v.protocol === 'IPv4' || Number(v.ipv6Prefix) === 128)
    && !protectedNames.has(v.name.toLowerCase());
}

export function ipXmlConfig(out) {
  const v = out.input;
  if (supportedRouted(out)) return routedOperations(out, false);
  if (!supportedLoopback(out)) return xmlSection('Interface configuration', v.platform, out.config);
  const block = [
    `<!-- INCOMPLETE: tested only on a ${v.platform === PLATFORMS[0] ? '3926v2' : '3984'} running SAOS 10.12.00-0228 with new data loopbacks. Verify the target and ownership; merge retains existing addresses and may modify an existing interface. -->`,
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
    `    <config><interfaces xmlns="${INTERFACES}"><interface>`,
    `      <name>${v.name}</name><config><name>${v.name}</name><type xmlns="${IF_AUGMENT}">loopback</type></config>`,
    ...(v.protocol !== 'IPv6' ? [
      `      <ipv4 xmlns="${IP}"><addresses><address><ip>${v.address}</ip><config><ip>${v.address}</ip><prefix-length>32</prefix-length></config></address></addresses></ipv4>`,
    ] : []),
    ...(v.protocol !== 'IPv4' ? [
      `      <ipv6 xmlns="${IP}"><addresses><address><ip>${v.ipv6Address}</ip><config><ip>${v.ipv6Address}</ip><prefix-length>128</prefix-length></config></address></addresses></ipv6>`,
    ] : []),
    '    </interface></interfaces></config>',
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
  return { title: 'Loopback configuration - SAOS10 XML', format: 'XML', incomplete: true, blocks: [block] };
}

export function ipXmlRemoval(out) {
  const v = out.input;
  if (supportedRouted(out)) return routedOperations(out, true);
  if (!supportedLoopback(out)) return xmlSection('Removal commands', v.platform, out.remove);
  const block = [
    `<!-- INCOMPLETE: tested only on a ${v.platform === PLATFORMS[0] ? '3926v2' : '3984'} running SAOS 10.12.00-0228. Verify target, ownership and dependencies; this deletes the entire interface and fails if it is absent. -->`,
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    '  <edit-config><target><running/></target><default-operation>none</default-operation>',
    `    <config><interfaces xmlns="${INTERFACES}"><interface xmlns:nc="${NETCONF}" nc:operation="delete"><name>${v.name}</name></interface></interfaces></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
  return { title: 'Loopback removal - SAOS10 XML', format: 'XML', incomplete: true, blocks: [block] };
}
