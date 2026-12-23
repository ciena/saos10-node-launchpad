import * as Engine from '../generator/l2evc.js';
import { parseXml, x } from '@node-net/netconf/core';
import { xmlSection } from '../generator/xml-output.js';
import { buildEvcCreateDraft } from '../generator/evc-create-draft.ts';
import { buildEvcRemovalConfigs } from '../generator/evc-remove-config.ts';
import { buildSoamCreateDraft } from '../generator/soam-create-draft.ts';
import { buildEvcIntent, buildEvcRemovalIntent } from './EvcCandidate.ts';

type Output = ReturnType<typeof Engine.generate>;

export function evcXmlGlobalCfm(out: Output) {
  const operations = new Map<string, string>();
  const is392 = out.input.device === Engine.DEVICE_392X;
  for (const state of ['enable', 'disable']) {
    operations.set(`cfm-global-config admin-state ${state}`, [
      '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
      '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
      `    <config><cfm-global-config xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm"><admin-state>${state}</admin-state></cfm-global-config></config>`,
      '  </edit-config>',
      '</rpc>',
    ].join('\n'));
  }
  for (const command of out.cfm.global) {
    const policy = /^cfm-global-config admin-state (enable|disable) frame-to-cos-map-policy (default|fp-inherit)$/.exec(command);
    if (policy && !is392) {
      operations.set(command, [
        '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
        '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
        `    <config><cfm-global-config xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm"><admin-state>${policy[1]}</admin-state><frame-to-cos-map-policy>${policy[2]}</frame-to-cos-map-policy></cfm-global-config></config>`,
        '  </edit-config>',
        '</rpc>',
      ].join('\n'));
      continue;
    }
    const match = /^maintenance-domain ([A-Za-z0-9_.:-]{1,43}) name-type character-string name \1 md-level ([0-7]) mhf-creation none id-permission chassis$/.exec(command);
    if (!match) continue;
    const [, id, level] = match;
    operations.set(command, [
      `<!-- INCOMPLETE: maintenance-domain levels 0-7 were tested on ${is392 ? '3926v2' : '3984'} SAOS 10.12.00-0228${is392 ? '; the existing level-2 domain was temporarily deleted and restored' : ' with new, unused domains'}. This can modify an existing shared domain and affect its associations; inspect ownership, configuration and references first. Global CFM and other domain settings may be missing. Separate RPCs are non-atomic. -->`,
      '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
      '  <edit-config><target><running/></target><default-operation>merge</default-operation>',
      `    <config><maintenance-domain xmlns="http://metroethernetforum.org/ns/yang/mef-cfm"><id>${id}</id><name-type>character-string</name-type><name>${id}</name><md-level>${level}</md-level><mhf-creation>none</mhf-creation><id-permission>chassis</id-permission></maintenance-domain></config>`,
      '  </edit-config>',
      '</rpc>',
    ].join('\n'));
  }
  return xmlSection('Global CFM', 'SAOS10', out.cfm.global, operations);
}

export function evcXmlOneTime(out: Output, kind: 'classifiers' | 'l2cp' | 'meters') {
  const operations = new Map<string, string>();
  const titles = { classifiers: 'Template classifiers', l2cp: 'L2CP forwarding', meters: 'Sample meter profiles' };
  const wrap = (root: string, namespace: string, content: string) => [
    `<!-- INCOMPLETE: this shared prerequisite merge was tested on ${out.input.device === Engine.DEVICE_392X ? '3926v2' : '3984'} SAOS 10.12.00-0228 with new objects only. It can modify an existing shared object; inspect its configuration, ownership and references first. Separate RPCs are non-atomic; stop and inspect state after an error. Verify target support. -->`,
    '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
    '  <edit-config><target><running/></target><default-operation>merge</default-operation>',
    `    <config><${root} xmlns="${namespace}">${content}</${root}></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');

  if (kind === 'classifiers') {
    const entries = [
    ['CLASSIFIER_4096', 'untagged-exclude-priority-tagged false', '<untagged-exclude-priority-tagged>false</untagged-exclude-priority-tagged>'],
    ['CLASSIFIER_4097', 'logical-not false vtags "1"', '<logical-not>false</logical-not><vtags><tag>1</tag></vtags>'],
    ['CLASSIFIER_L2cp', 'l2cp-exclude-priority-tagged false', '<l2cp-exclude-priority-tagged>false</l2cp-exclude-priority-tagged>'],
    ];
    for (const [name, cli, value] of entries) {
    const command = `classifiers classifier "${name}" filter-entry "classifier:vtag-stack" ${cli}`;
    operations.set(command, wrap('classifiers', 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier',
      `<classifier><name>${name}</name><filter-entry><filter-parameter>vtag-stack</filter-parameter>${value}</filter-entry></classifier>`));
    }
  } else if (kind === 'l2cp') {
    const prefix = 'l2cp-profiles l2cp-profile FWD_ALL';
    const profile = (value: string) => wrap('l2cp-profiles', 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-l2cp-profile',
    `<l2cp-profile><name>FWD_ALL</name>${value}</l2cp-profile>`);
    operations.set(`${prefix} untagged-cos-policy fixed fixed-cos 40`,
    profile('<untagged-cos-policy>fixed</untagged-cos-policy><fixed-cos>40</fixed-cos>'));
    for (const protocol of ['xstp', 'bridge-rsvd-0b0f', 'bridge-rsvd-0c0d', 'garp-block', 'ptp', 'gmrp', 'gvrp',
    'all-bridges-block', 'cisco-cdp', 'cisco-dtp', 'cisco-pagp', 'cisco-udld', 'cisco-vtp', 'cisco-stp-uplink-fast',
    'cisco-vlan-bridge', 'port-auth', 'e-lmi', 'lldp', 'ptp-peer-delay', 'bridge-block', 'is-is', 'lacp', 'lamp', 'link-oam', 'esmc']) {
    operations.set(`${prefix} protocol-disposition ${protocol} untagged-disposition forward`,
      profile(`<protocol-disposition><protocol>${protocol}</protocol><untagged-disposition>forward</untagged-disposition></protocol-disposition>`));
    }
  } else {
    const meters = [
    ['BP_PROFILE_1', '100000', '900000', '128', '1280'],
    ['BP_PROFILE_2', '200000', '1800000', '250', '2500'],
    ['BP_PROFILE_3', '300000', '2700000', '375', '4000'],
    ['BP_PROFILE_5', '500000', '4500000', '625', '4000'],
    ['BP_PROFILE_10', '1000000', '9000000', '1280', '4000'],
    ['BP_PROFILE_9.9', '9900000', '', '4000', ''],
    ];
    for (const [name, cir, eir, cbs, ebs] of meters) {
    const command = `meter-profiles meter-profile ${name} cir ${cir}${eir ? ` eir ${eir}` : ''} cbs ${cbs}${ebs ? ` ebs ${ebs}` : ''}`;
    operations.set(command, wrap('meter-profiles', 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-meter-profile',
      `<meter-profile><name>${name}</name><cir>${cir}</cir>${eir ? `<eir>${eir}</eir>` : ''}<cbs>${cbs}</cbs>${ebs ? `<ebs>${ebs}</ebs>` : ''}</meter-profile>`));
    }
  }
  return xmlSection(titles[kind], 'SAOS10', Engine.SAMPLE_ONE_TIME[kind], operations);
}

export function evcXmlFixedCos(out: Output, side: 'left' | 'right') {
  const section = out.fixedCos[side];
  const operations = new Map<string, string>();
  const fixedCos = out.input[side].fixedCos;
  const value = ['0', '1', '2', '3', '4', '5', '6', '7'].includes(fixedCos) ? Number(fixedCos) * 8 : undefined;
  const prefix = `frame-to-cos-maps frame-to-cos-map fixed_${value}`;
  const wrap = (content: string) => [
    `<!-- INCOMPLETE: fixed_${value} profile edits tested on 3984 SAOS 10.12.00-0228 with a new, unreferenced map${value === 40 ? ' using a synthetic map name' : ''}. This merge may change a shared map; inspect its configuration, ownership and references first. Existing entries may conflict; separate edits are non-atomic and can leave partial changes. Stop and inspect after an error. Verify target support. Service configuration is separate and may be incomplete. -->`,
    '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
    '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
    `    <config><frame-to-cos-maps xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-frame-to-cos-map"><frame-to-cos-map><name>fixed_${value}</name>${content}</frame-to-cos-map></frame-to-cos-maps></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
  if (out.input.device !== Engine.DEVICE_392X && section.used && value !== undefined
      && !out.warnings.some(w => w.level === 'error')) {
    operations.set(`${prefix} non-conforming-cos ${value} non-conforming-color green`,
      wrap(`<non-conforming-cos>${value}</non-conforming-cos><non-conforming-color>green</non-conforming-color>`));
    for (let pcp = 0; pcp <= 7; pcp++) {
      for (const [suffix, dei, color] of [['', 'disabled', 'green'], ['-dei', 'enabled', 'yellow']]) {
        const name = `pcp${pcp}${suffix}`;
        operations.set(`${prefix} map-entry ${name} pcp ${pcp} dei ${dei} cos ${value} color ${color}`,
          wrap(`<map-entry><name>${name}</name><pcp>${pcp}</pcp><dei>${dei}</dei><cos>${value}</cos><color>${color}</color></map-entry>`));
      }
    }
  }
  return xmlSection(`Fixed CoS profile - ${side}`, 'SAOS10', section.lines, operations);
}

export function evcXmlVerification(out: Output) {
  const lines = [...out.show, ...(out.input.cfm.enabled ? out.cfm.show : [])];
  const intent = buildEvcRemovalIntent(out);
  const operations = new Map<string, string>();
  const command = `show run config | grep ${out.input.serviceName}`;
  if (intent && out.show[0] === command) {
    const [left, right] = intent.endpoints;
    operations.set(command, [
      '<!-- INCOMPLETE: partial named FD and flow-point configuration read, not a grep equivalent. It omits CFM, classifiers and other matching configuration, and may return additional object fields. Missing generated names do not prove that the service or other flow points are absent. Tested on 3984 SAOS 10.12.00-0228; verify target and names. -->',
      '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
      '  <get-config><source><running/></source><filter type="subtree">',
      `    <fds xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd"><fd><name>${intent.fd}</name></fd></fds>`,
      `    <fps xmlns="urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp"><fp><name>${left.fp}</name></fp><fp><name>${right.fp}</name></fp></fps>`,
      '  </filter></get-config>',
      '</rpc>',
    ].join('\n'));
  }
  return xmlSection('Service & CFM verification', 'SAOS10', lines, operations);
}

export function evcXmlRemoval(out: Output) {
  const intent = buildEvcRemovalIntent(out);
  if (!intent) return xmlSection('Service removal', 'SAOS10', out.nuke);
  const { configs } = buildEvcRemovalConfigs(intent);
  const warning = `INCOMPLETE: ordered non-atomic delete; verify target, ownership and dependencies. Delete fails if an object is absent. CFM and classifiers may be shared. Stop and inspect state after any failure.`;
  return { title: 'Service removal - SAOS10 XML', format: 'XML', incomplete: true,
    blocks: configs.map((config, index) => [
      `<!-- ${warning} Operation ${index + 1}/${configs.length}. -->`,
      `<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${index + 1}">`,
      '  <edit-config><target><running/></target><default-operation>none</default-operation>',
      `    ${config}`,
      '  </edit-config>',
      '</rpc>',
    ].join('\n')) };
}

export function evcXmlConfig(out: Output) {
  const service = Engine.generate({ ...out.input, cfm: { ...out.input.cfm, enabled: false } });
  const serviceLines = service.config.filter(line => !line.skip);
  const portOperations = new Map<string, string>();
  const portEdit = (port: string, content: string) => [
    '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="1">',
    '  <edit-config><target><running/></target><default-operation>merge</default-operation>',
    `    <config><logical-ports xmlns="urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port"><logical-port><name>${port}</name>${content}</logical-port></logical-ports></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
  if (!service.warnings.some(warning => warning.level === 'error')) {
    for (const line of serviceLines) {
      if (out.input.device === Engine.DEVICE_392X && (line.id === 'C12' || line.id === 'C13')) {
        const fixed = /^logical-ports logical-port ([1-9][0-9]{0,2}) fixed-cos (0|8|16|24|32|40|48|56) fixed-color green$/.exec(line.text);
        if (fixed && Number(fixed[1]) <= 256) {
          portOperations.set(line.text, portEdit(fixed[1], `<fixed-cos>${fixed[2]}</fixed-cos><fixed-color>green</fixed-color>`));
        }
      }
      if (out.input.device === Engine.DEVICE_392X && line.id.startsWith('LP-MAP-POLICY-')) {
        const policy = /^logical-ports logical-port ([1-9][0-9]{0,2}) frame-to-cos-map-policy (dscp|outer-tag)$/.exec(line.text);
        if (policy && Number(policy[1]) <= 256) {
          portOperations.set(line.text, portEdit(policy[1], `<frame-to-cos-map-policy>${policy[2]}</frame-to-cos-map-policy>`));
        }
      }
      if (out.input.device === Engine.DEVICE_392X && /^LP-MAP-(left|right)$/.test(line.id)) {
        const map = /^logical-ports logical-port ([1-9][0-9]{0,2}) frame-to-cos-map ([A-Za-z0-9][A-Za-z0-9_.-]{0,43})$/.exec(line.text);
        if (map && Number(map[1]) <= 256) {
          portOperations.set(line.text, portEdit(map[1], `<frame-to-cos-map>${map[2]}</frame-to-cos-map>`));
        }
      }
      if (line.id !== 'MTU-L' && line.id !== 'MTU-R') continue;
      const match = /^logical-ports logical-port ([1-9][0-9]{0,2}) mtu ([1-9][0-9]*)$/.exec(line.text);
      if (!match || Number(match[1]) > 256 || Number(match[2]) < 64 || Number(match[2]) > 9800) continue;
      portOperations.set(line.text, [
        `<!-- INCOMPLETE: shared logical-port MTU merge tested with representative values on an unused ${out.input.device === Engine.DEVICE_392X ? '3926v2' : '3984'} port, SAOS 10.12.00-0228. Changing a port can affect every service using it; verify target, ownership, references and current MTU before applying. Separate RPCs are non-atomic; other service commands may be missing. -->`,
        `<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${line.id === 'MTU-L' ? 1 : 2}">`,
        '  <edit-config><target><running/></target><default-operation>merge</default-operation>',
        `    <config><logical-ports xmlns="urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port"><logical-port><name>${match[1]}</name><mtu>${match[2]}</mtu></logical-port></logical-ports></config>`,
        '  </edit-config>',
        '</rpc>',
      ].join('\n'));
    }
  }
  const fallback = () => xmlSection('Service configuration', 'SAOS10', [
    ...serviceLines, ...(out.input.cfm.enabled ? out.cfm.config.filter(line => !line.skip) : []),
  ], portOperations);
  const originalIntent = buildEvcIntent(service);
  if (!originalIntent) return fallback();
  const mtuService = out.input.emitMtu && !out.input.cfm.enabled && portOperations.size === 2
    && originalIntent.shape === '3984 UNI-UNI' && originalIntent.forwardingDomain.mode === 'vpls'
    && originalIntent.classifiers.length === 1
    && originalIntent.classifiers.every(item => 'vlanId' in item && item.vlanMax === undefined)
    && originalIntent.endpoints.every(endpoint => endpoint.classifiers.length === 1);
  const isQosLine = (id: string) => id === 'C12' || id === 'C13' || /^LP-MAP-(POLICY-)?(left|right)$/.test(id);
  const qosLines = serviceLines.filter(line => isQosLine(line.id));
  const qosBase = out.input.device === Engine.DEVICE_392X && !out.input.emitMtu && !out.input.cfm.enabled
    && qosLines.length > 0 && qosLines.every(line => portOperations.has(line.text))
    ? Engine.generate({ ...service.input,
      left: { ...service.input.left, fixedCos: '(disabled)', frameToCos: '', mapPolicy: '(none)' },
      right: { ...service.input.right, fixedCos: '(disabled)', frameToCos: '', mapPolicy: '(none)' } })
    : undefined;
  const qosService = qosBase && JSON.stringify(serviceLines.filter(line => !isQosLine(line.id)).map(line => line.text))
    === JSON.stringify(qosBase.config.filter(line => !line.skip && !isQosLine(line.id)).map(line => line.text));
  const intent = mtuService ? buildEvcIntent(Engine.generate({ ...service.input, emitMtu: false }))
    : qosService && qosBase ? buildEvcIntent(qosBase) : originalIntent;
  if (!intent) return fallback();
  const portBlocks = mtuService || qosService ? [...portOperations.values()] : [];
  const twoSharedVlans = intent.shape === '3984 UNI-UNI' && intent.forwardingDomain.mode === 'vpls'
    && intent.classifiers.length === 2 && intent.classifiers.every(item => 'vlanId' in item)
    && intent.endpoints.every(endpoint => endpoint.classifiers.join('\0')
      === intent.classifiers.map(item => item.name).join('\0'));
  const l2cpService = intent.shape === '3984 UNI-UNI' && intent.forwardingDomain.mode === 'vpls'
    && !out.input.cfm.enabled && !out.input.emitMtu && !!intent.forwardingDomain.l2cpProfile
    && intent.classifiers.length === 2
    && intent.classifiers.filter(item => 'vlanId' in item && item.vlanMax === undefined).length === 1
    && intent.classifiers.some(item => 'kind' in item && item.kind === 'l2cp')
    && intent.endpoints.every(endpoint => endpoint.classifiers.length <= 2
      && (!endpoint.qos || Object.keys(endpoint.qos).every(key => key === 'meterProfile' || key === 'pfgGroup')));
  const qosService398 = intent.shape === '3984 UNI-UNI' && intent.forwardingDomain.mode === 'vpls'
    && !out.input.cfm.enabled && !out.input.emitMtu
    && (l2cpService || (!intent.forwardingDomain.l2cpProfile && intent.classifiers.length === 1
      && intent.classifiers.every(item => 'vlanId' in item && item.vlanMax === undefined)))
    && intent.endpoints.some(endpoint => endpoint.qos)
    && intent.endpoints.every(endpoint => endpoint.classifiers.length <= (l2cpService ? 2 : 1)
      && (!endpoint.qos || Object.keys(endpoint.qos).every(key => key === 'meterProfile' || key === 'pfgGroup')));
  const vpws392Enni = !out.input.cfm.enabled && !qosLines.length
    && ['3926 UNI-ENNI', '3926 ENNI-UNI', '3926 ENNI-ENNI'].includes(intent.shape)
    && intent.forwardingDomain.mode === 'vpws' && intent.classifiers.length === 2
    && intent.classifiers.every(item => 'vlanId' in item && item.vlanMax === undefined
      && item.vlanId !== intent.forwardingDomain.vlanId)
    && intent.endpoints.every(endpoint => endpoint.classifiers.length === 1)
    && intent.endpoints[0].classifiers[0] !== intent.endpoints[1].classifiers[0];
  if (!['3984 UNI-ENNI', '3984 ENNI-UNI', '3984 ENNI-ENNI', '3984 UNI-UNI',
    '3926 UNI-UNI', '3926 UNI-ENNI', '3926 ENNI-UNI', '3926 ENNI-ENNI'].includes(intent.shape)
    || (intent.shape === '3984 UNI-UNI' && intent.classifiers.length > 1 && !twoSharedVlans && !l2cpService)
    || (intent.forwardingDomain.mode !== 'vpls'
      && !(['3984 UNI-UNI', '3926 UNI-UNI'].includes(intent.shape) && intent.classifiers.length === 1
        && intent.endpoints.every(endpoint => endpoint.classifiers.length === 1)) && !vpws392Enni)
    || (intent.forwardingDomain.l2cpProfile && !l2cpService)
    || (intent.forwardingDomain.pfgProfile && !qosService398)
    || intent.classifiers.some(item => 'vlanId' in item ? item.vlanMax !== undefined
      && !(intent.shape === '3984 UNI-UNI' && intent.forwardingDomain.mode === 'vpls'
        && (intent.classifiers.length === 1 || twoSharedVlans))
      : !(l2cpService && item.kind === 'l2cp') && !(intent.shape === '3984 UNI-UNI' && intent.classifiers.length === 1
        && (item.kind === 'all-tags' || (intent.forwardingDomain.mode === 'vpls' && item.kind === 'untagged'))))
    || intent.endpoints.some(endpoint => endpoint.logicalPortKind || endpoint.mtu !== undefined
      || endpoint.fixedCos !== undefined || endpoint.logicalPortQos || (endpoint.qos && !qosService398))) return fallback();
  const [left, right] = intent.endpoints;
  const verified392Enni = (endpoint: typeof left) => endpoint.ingress?.operation === 'stamp-vid-value'
    && endpoint.ingress.tpid === undefined && endpoint.egress?.operation === 'stamp-vid-value'
    && endpoint.egress.tpid === 'tpid-8100';
  const verified392Uni = (endpoint: typeof left) => endpoint.ingress?.operation === 'push-vid'
    && endpoint.ingress.tpid === 'tpid-8100' && endpoint.egress?.operation === 'pop-type';
  const distinctSingleClassifiers = intent.classifiers.length === 2
    && intent.classifiers.every(classifier => 'vlanId' in classifier
      && classifier.vlanMax === undefined && classifier.vlanId !== intent.forwardingDomain.vlanId)
    && intent.endpoints.every(endpoint => endpoint.classifiers.length === 1)
    && left.classifiers[0] !== right.classifiers[0];
  const verifiedShape = intent.shape === '3984 UNI-ENNI'
    ? !left.ingress && !left.egress && right.ingress?.operation === 'pop-type' && right.egress?.operation === 'push-vid'
    : intent.shape === '3984 ENNI-UNI'
      ? left.ingress?.operation === 'pop-type' && left.egress?.operation === 'push-vid'
        && left.egress.tpid === 'tpid-8100' && !right.ingress && !right.egress
        && left.classifiers.length === 1 && right.classifiers.length === 1
        && left.classifiers[0] !== right.classifiers[0]
    : intent.shape === '3984 ENNI-ENNI'
      ? distinctSingleClassifiers && intent.endpoints.every(endpoint =>
        endpoint.ingress?.operation === 'pop-type' && endpoint.egress?.operation === 'push-vid'
        && endpoint.egress.tpid === 'tpid-8100')
    : intent.shape === '3984 UNI-UNI'
      ? intent.endpoints.every(endpoint => !endpoint.ingress && !endpoint.egress)
      : intent.shape === '3926 ENNI-UNI'
        ? distinctSingleClassifiers && verified392Enni(left) && verified392Uni(right)
      : intent.shape === '3926 UNI-ENNI'
        ? distinctSingleClassifiers && verified392Uni(left) && verified392Enni(right)
      : intent.shape === '3926 ENNI-ENNI'
        ? distinctSingleClassifiers && verified392Enni(left) && verified392Enni(right)
      : intent.endpoints.every(endpoint => endpoint.ingress?.operation === 'push-vid'
        && endpoint.egress?.operation === 'pop-type');
  if (!verifiedShape) return fallback();
  let xml: string;
  try {
    xml = buildEvcCreateDraft(intent).xml;
  } catch (error) {
    if (error instanceof Error && (error.name === 'ZodError'
      || /^EVC intent (does not match|has inconsistent|has unsupported)/.test(error.message))) return fallback();
    throw error;
  }
  const netconf = 'urn:ietf:params:xml:ns:netconf:base:1.0';
  const classifierNs = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
  const config = parseXml(xml);
  const classifierRoot = config.child('classifiers', classifierNs);
  if (!classifierRoot || classifierRoot.childrenNamed('classifier', classifierNs).length !== intent.classifiers.length)
    throw new Error('EVC draft classifier structure does not match intent');
  const classifiers = classifierRoot.childrenNamed('classifier', classifierNs);
  const serviceConfig = x('config', { xmlns: netconf },
    ...config.elements.filter(element => element !== classifierRoot)).toString();
  const rpc = (payload: string, warning: string, index: number) => [
    `<!-- INCOMPLETE: ${warning} -->`,
    `<rpc xmlns="${netconf}" message-id="${index}">`,
    '  <edit-config><target><running/></target><default-operation>none</default-operation>',
    `    ${payload}`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
  const shared = classifiers.map((classifier, index) => rpc(
    x('config', { xmlns: netconf }, x('classifiers', { xmlns: classifierNs }, classifier)).toString(),
    `Shared classifier ${index + 1}/${classifiers.length}: create-only; an existing classifier fails. Inspect its complete configuration and references; skip this RPC only if the existing object is compatible. Do not ignore other errors. Separate RPCs are non-atomic; verify each result.`,
    portBlocks.length + index + 1));
  const operation = rpc(serviceConfig,
    `create-only draft for ${intent.shape} on SAOS 10.12.00-0228. Requires all classifiers to exist and be compatible. Verify ownership and prerequisites; existing FD or FPs may cause errors. Separate RPCs are non-atomic; inspect state after failure.`,
    portBlocks.length + shared.length + 1);
  let soam = out.input.cfm.enabled
    ? xmlSection('Service OAM', 'SAOS10', out.cfm.config.filter(line => !line.skip)).blocks : [];
  const soamIntent = out.input.cfm.enabled ? buildEvcIntent(out)?.soam : undefined;
  const measurements = soamIntent?.measurements;
  const defaultMeasurements = measurements
    && Object.keys(measurements).sort().join(',') === 'dmm,remoteMep,slm'
    && measurements.remoteMep === 1 && (measurements.dmm || measurements.slm);
  const dmmHundredMs = measurements
    && Object.keys(measurements).sort().join(',') === 'dmm,dmmOptions,remoteMep,slm'
    && measurements.remoteMep === 1 && measurements.dmm && !measurements.slm
    && Object.keys(measurements.dmmOptions ?? {}).sort().join(',') === 'interval'
    && measurements.dmmOptions?.interval === '100ms';
  const dmmTenSeconds = measurements
    && Object.keys(measurements).sort().join(',') === 'dmm,dmmOptions,remoteMep,slm'
    && measurements.remoteMep === 1 && measurements.dmm && !measurements.slm
    && Object.keys(measurements.dmmOptions ?? {}).sort().join(',') === 'interval'
    && measurements.dmmOptions?.interval === '10s';
  const supportedMeasurements = defaultMeasurements || dmmHundredMs || dmmTenSeconds;
  const staticRemote = !measurements && intent.shape === '3984 UNI-ENNI'
    && soamIntent?.staticRemote?.mepId === 1 && soamIntent.staticRemote.admin === 'enable'
    ? soamIntent.staticRemote : undefined;
  const is392Soam = ['3926 UNI-UNI', '3926 UNI-ENNI', '3926 ENNI-UNI', '3926 ENNI-ENNI'].includes(intent.shape);
  if (intent.forwardingDomain.mode === 'vpls'
    && intent.classifiers.every(item => 'vlanId' in item && item.vlanMax === undefined)
    && (is392Soam || ['3984 UNI-ENNI', '3984 ENNI-UNI', '3984 ENNI-ENNI', '3984 UNI-UNI'].includes(intent.shape)) && soamIntent
    && (!is392Soam || (!dmmHundredMs && !dmmTenSeconds
      && (intent.shape === '3926 UNI-UNI' ? intent.classifiers.length === 1
        && intent.endpoints.every(endpoint => endpoint.classifiers.length === 1
          && endpoint.classifiers[0] === intent.classifiers[0].name) : distinctSingleClassifiers)))
    && Object.keys(soamIntent).sort().join(',') === (supportedMeasurements
      ? 'association,direction,domain,flowPoint,forwardingDomain,localMep,measurements,vlanId'
      : staticRemote ? 'association,direction,domain,flowPoint,forwardingDomain,localMep,staticRemote,vlanId'
      : 'association,direction,domain,flowPoint,forwardingDomain,localMep,vlanId')
    && (is392Soam || soamIntent.domain === 'md3') && soamIntent.direction === 'up' && soamIntent.localMep === 2) {
    const { domain, association, forwardingDomain, flowPoint, localMep, vlanId } = soamIntent;
    const ma = `maintenance-domain ${domain} maintenance-association ${association}`;
    const mep = `${ma} maintenance-association-end-point ${localMep}`;
    const expected = [
      `${ma} name-type character-string name ${association} ccm-interval 1s ccm-loss-num 3 component-list 1 mhf-creation defer id-permission defer fd-name ${forwardingDomain}`,
      `${mep} interface ${flowPoint} direction up administrative-state true ccm-ltm-priority 3${is392Soam ? '' : ' accelerate false'}`,
      ...(staticRemote ? [`${ma} remote-mep-config 1 mac-address ${staticRemote.mac} admin-state enable`] : []),
      `${mep} continuity-check cci-enabled true lowest-fault-priority-defect remote-mac-error fng-alarm-time 0 fng-reset-time 1000`,
      ...(supportedMeasurements && measurements.dmm ? [
        `${mep} delay-measurements delay-measurement-config 2 operation-type create remote-mep-id 1 version Y.1731-2008 message-period ${dmmTenSeconds ? 10000 : dmmHundredMs ? 100 : 1000} priority 3 frame-size 64 measurement-interval 15 number-intervals-stored 32 align-measurement-intervals false align-measurement-offset 0 bins-per-fd-interval 3 bins-per-ifdv-interval 2 bins-per-fdr-interval 2 session-type proactive repetition-period 0 start-time-type immediate stop-time-type none test-id 4`,
      ] : []),
      ...(supportedMeasurements && measurements.slm ? [
        `${mep} loss-measurements loss-measurement-config 2 operation-type create remote-mep-id 1 measurement-type slm version Y.1731-2008 message-period 1000 priority 3 frame-size 64 measurement-interval 15 number-intervals-stored 32 align-measurement-intervals true align-measurement-offset 0 availability-measurement-interval 15 availability-number-consecutive-flr-measurements 10 availability-flr-threshold 50000 availability-number-consecutive-intervals 10 availability-number-consecutive-high-flr 5 session-type proactive repetition-period 0 start-time-type immediate stop-time-type none measured-fl-forward-threshold 0 measured-fl-backward-threshold 0 test-id 4`,
      ] : []),
      `${mep} l2-transform tpid tpid-8100 vlanid ${vlanId}`,
    ];
    const actual = out.cfm.config.filter(line => !line.skip).map(line => line.text);
    if (actual.length === expected.length && actual.every((line, index) => line === expected[index])) {
      try {
        const draft = buildSoamCreateDraft(soamIntent);
        const periodNote = dmmTenSeconds
          ? ' A DMM 10-second message period (10000 ms) was tested on 3984 UNI/ENNI VPLS shapes; measurement operation was not established.'
          : dmmHundredMs ? ' A DMM 100 ms message period was tested; other non-default measurement settings remain unverified.' : '';
        soam = [[
            `<!-- INCOMPLETE: create-only SOAM association tested on ${is392Soam ? '3926v2' : '3984'} SAOS 10.12.00-0228 with new objects and an existing domain.${staticRemote ? ' Static remote MEP configuration was tested with one MAC address; remote-MEP operation was not tested.' : ''}${periodNote} Verify CFM, domain, FD and FP prerequisites and ownership. Existing associations fail; forwarding, measurement results and other options are unverified. -->`,
          `<rpc xmlns="${netconf}" message-id="${portBlocks.length + shared.length + 2}">`,
          '  <edit-config><target><running/></target><default-operation>none</default-operation>',
          `    <config>${draft.xml}</config>`,
          '  </edit-config>',
          '</rpc>',
        ].join('\n')];
      } catch (error) {
        if (!(error instanceof Error && error.name === 'ZodError')) throw error;
      }
    }
  }
  return { title: 'Service configuration - SAOS10 XML', format: 'XML', incomplete: true,
    blocks: [...portBlocks, ...shared, operation, ...soam] };
}
