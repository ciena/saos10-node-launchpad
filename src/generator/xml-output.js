const NETCONF = 'urn:ietf:params:xml:ns:netconf:base:1.0';
const FP = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp';
const LOGICAL_PORT = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port';
const INTERFACES = 'http://openconfig.net/yang/interfaces';
const IP = 'http://ciena.com/ns/yang/ciena-openconfig-if-ip';
const CIENA_INTERFACES = 'http://ciena.com/ns/yang/ciena-openconfig-interfaces';
const UNDERLAY = 'http://ciena.com/ns/yang/ciena-underlay-binding';
const RIB = 'http://ciena.com/ns/yang/ciena/ciena-rib';
const CFM = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm';
const SOAM = 'http://www.ciena.com/ns/yang/ciena-soam-pm';
const MAC_MANAGEMENT = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-mac-management';

const xmlText = value => String(value).replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
const commentText = value => String(value)
  .replace(/[^\x09\x0a\x0d\x20-\ud7ff\ue000-\ufffd]/g, '?')
  .replace(/-(?=-)/g, '- ').replace(/-$/, '- ');

const comment = value => `<!-- ${commentText(value)} -->`;

function flowPointReads(name) {
  const sections = [
    ['fps', ['fd-name', 'logical-port', 'mtu-size', 'admin-state', 'classifier-list', 'classifier-list-precedence', 'stats-collection']],
    ['fps-operational-state', ['oper-state']],
    ['fps-state', ['rxAcceptedBytes', 'rxAcceptedFrames', 'txForwardedBytes', 'txForwardedFrames', 'rxYellowBytes', 'rxYellowFrames', 'rxDroppedBytes', 'rxDroppedFrames']],
  ];
  return sections.map(([root, fields], index) => [
    comment(`INCOMPLETE: partial read ${index + 1}/3 returns selected fields, not identical CLI output. Verify target support.`),
    `<rpc xmlns="${NETCONF}" message-id="${index + 1}">`,
    `  <get><filter type="subtree"><${root} xmlns="${FP}"><fp>`,
    `    <name>${xmlText(name)}</name>${fields.map(field => `<${field}/>`).join('')}`,
    `  </fp></${root}></filter></get>`,
    '</rpc>',
  ].join('\n'));
}

function cfmRead(list, namespace, keys = '') {
  return [
    comment(`INCOMPLETE: partial CFM operational read, not identical CLI output; tested on 3984 SAOS 10.12.00-0228. Some fields may be absent and measurements change over time. ${keys ? '' : 'This reads all MEPs and may return substantial data. '}Verify target support.`),
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    `  <get><filter type="subtree"><cfm-state xmlns="${CFM}">`,
    `    <${list}${namespace ? ` xmlns="${namespace}"` : ''}>${keys}</${list}>`,
    '  </cfm-state></filter></get>',
    '</rpc>',
  ].join('\n');
}

/**
 * Format one output section without interpreting arbitrary CLI as XML.
 */
export function xmlSection(title, platform, lines, verifiedOperations = new Map()) {
  if (!platform.startsWith('SAOS10')) {
    return { title: `${title} - ${platform} CLI`, format: 'CLI', incomplete: false,
      blocks: [lines.map(line => typeof line === 'string' ? line : line.text).join('\n')] };
  }
  const commands = lines.map(line => typeof line === 'string' ? line : line.text)
    .map(line => line.trim()).filter(line => line && !line.startsWith('#')
      && !['config', 'exit', 'apply', 'return'].includes(line));
  const blocks = commands.flatMap(command => {
    if (verifiedOperations.has(command)) return [verifiedOperations.get(command)];
    if (command === 'show cfm meps') return [cfmRead('maintenance-association-end-point')];
    if (command === 'show cfm remote-meps') return [cfmRead('remote-mep')];
    if (command === 'show ip interface brief' || command === 'show ipv6 interfaces brief') {
      const family = command === 'show ip interface brief' ? 'ipv4' : 'ipv6';
      return [[
        comment('INCOMPLETE: partial interface summary may include additional interfaces, omit unassigned addresses, and differ from CLI formatting; it reads all interfaces and may be large. Tested on 3984 SAOS 10.12.00-0228; verify target support.'),
        `<rpc xmlns="${NETCONF}" message-id="1">`,
        `  <get><filter type="subtree"><interfaces xmlns="${INTERFACES}"><interface><name/>`,
        `    <state><oper-status/><admin-status xmlns="${CIENA_INTERFACES}"/><role xmlns="${CIENA_INTERFACES}"/><vrfName xmlns="${CIENA_INTERFACES}"/></state>`,
        `    <config><underlay-binding xmlns="${UNDERLAY}"><config><fd/></config></underlay-binding></config>`,
        `    <${family} xmlns="${IP}"><addresses><address><ip/><state><prefix-length/><origin/></state></address></addresses></${family}>`,
        '  </interface></interfaces></filter></get>',
        '</rpc>',
      ].join('\n')];
    }
    if (command === 'show ip route' || command === 'show ipv6 routes') {
      const family = command === 'show ip route' ? 'ipv4' : 'ipv6';
      return [[
        comment('INCOMPLETE: default-VRF routing read may include additional or inactive routes, differs from CLI selection and formatting, and may be large. Tested on 3984 SAOS 10.12.00-0228; verify target support.'),
        `<rpc xmlns="${NETCONF}" message-id="1">`,
        `  <get><filter type="subtree"><rib-state xmlns="${RIB}"><vrf>`,
        `    <name>default</name><${family}/>`,
        '  </vrf></rib-state></filter></get>',
        '</rpc>',
      ].join('\n')];
    }
    const cfm = /^show cfm (meps|delay-measurements|synthetic-loss-measurement) md-id ([A-Za-z0-9_.-]{1,64}) ma-id ([A-Za-z0-9_.-]{1,64}) local-mep-id ([1-9][0-9]{0,3})(?: (fdr-stats ifdv-stats meas-stats|fl-stats meas-stats avail-stats))?$/.exec(command);
    if (cfm && Number(cfm[4]) <= 8191
        && (!cfm[5] || cfm[1] === 'delay-measurements' && cfm[5] === 'fdr-stats ifdv-stats meas-stats'
          || cfm[1] === 'synthetic-loss-measurement' && cfm[5] === 'fl-stats meas-stats avail-stats')) {
      const list = cfm[1] === 'meps' ? 'maintenance-association-end-point'
        : cfm[1] === 'delay-measurements' ? 'delay-measurement-current-stats' : 'loss-measurement-current-stats';
      const keys = `<md-id>${xmlText(cfm[2])}</md-id><ma-id>${xmlText(cfm[3])}</ma-id><mep-identifier>${cfm[4]}</mep-identifier>`;
      return [cfmRead(list, cfm[1] === 'meps' ? undefined : SOAM, keys)];
    }
    const ipInterface = /^show (ip|ipv6) interfaces interface ([A-Za-z0-9][A-Za-z0-9_.-]{0,14})$/.exec(command);
    if (ipInterface) {
      const family = ipInterface[1] === 'ip' ? 'ipv4' : 'ipv6';
      return [[
        comment('INCOMPLETE: partial IP interface read, not identical CLI output; tested on 3984 SAOS 10.12.00-0228. Flow-point, port and classifier associations are not included. Verify target support.'),
        `<rpc xmlns="${NETCONF}" message-id="1">`,
        `  <get><filter type="subtree"><interfaces xmlns="${INTERFACES}"><interface>`,
        `    <name>${xmlText(ipInterface[2])}</name><config/><state/>`,
        `    <${family} xmlns="${IP}"><addresses><address><ip/><state/></address></addresses></${family}>`,
        '  </interface></interfaces></filter></get>',
        '</rpc>',
      ].join('\n')];
    }
    const fp = /^show flow-points flow-point ([A-Za-z0-9_.:-]{1,128})(?: statistics)?$/.exec(command);
    if (fp) return flowPointReads(fp[1]);
    const port = /^show ettps ettp ([1-9][0-9]{0,2}|[12]\/[12]) statistics$/.exec(command);
    if (port && (port[1].includes('/') || Number(port[1]) <= 256)) return [[
      comment('INCOMPLETE: partial interface counter read, not identical CLI output. Verify target support.'),
      `<rpc xmlns="${NETCONF}" message-id="1">`,
      `  <get><filter type="subtree"><interfaces xmlns="${INTERFACES}"><interface>`,
      `    <name>${xmlText(port[1])}</name><state><counters/></state>`,
      '  </interface></interfaces></filter></get>',
      '</rpc>',
    ].join('\n')];
    const logical = /^show logical-ports logical-port ([A-Za-z0-9_.:/-]{1,45})$/.exec(command);
    if (logical) return [
      ['logical-ports', 'logical-port', ['admin-state', 'binding', 'mtu', 'description']],
      ['logical-port-oper-status', 'logical-port-status', ['oper-state', 'binding']],
    ].map(([root, list, fields], index) => [
      comment(`INCOMPLETE: partial logical-port read ${index + 1}/2 returns selected fields, not identical CLI output. Verify target support.`),
      `<rpc xmlns="${NETCONF}" message-id="${index + 1}">`,
      `  <get><filter type="subtree"><${root} xmlns="${LOGICAL_PORT}"><${list}>`,
      `    <name>${xmlText(logical[1])}</name>${fields.map(field => `<${field}/>`).join('')}`,
      `  </${list}></${root}></filter></get>`,
      '</rpc>',
    ].join('\n'));
    const macFdb = /^show mac-fdbs forwarding-domain ([A-Za-z0-9_.:-]{1,45})$/.exec(command);
    if (macFdb) return [[
      comment('VERIFIED SHAPE (one populated FDB): the read-only named GET for vplstest1111 matched the CLI table on both 3984s running SAOS 10.12.00-0228-GA (learn count, absent count, MAC addresses, flow points and learn type). Other FDB names, platforms and releases are unverified; dynamic entries can change.'),
      `<rpc xmlns="${NETCONF}" message-id="1">`,
      `  <get><filter type="subtree"><fdbs-state xmlns="${MAC_MANAGEMENT}"><fdb>`,
      `    <name>${xmlText(macFdb[1])}</name>`,
      '  </fdb></fdbs-state></filter></get>',
      '</rpc>',
    ].join('\n')];
    return [comment(`INCOMPLETE: NETCONF equivalent not verified. Do not apply this sequence as a complete configuration. CLI: ${command}`)];
  });
  if (!blocks.length) blocks.push(comment('No generated operations in this section.'));
  return { title: `${title} - SAOS10 XML`, format: 'XML', incomplete: commands.length > 0, blocks };
}

export function displayXmlSection(section) {
  if (section.format !== 'XML') return section;
  const missing = '<!-- INCOMPLETE: NETCONF equivalent not verified.';
  const blocks = section.blocks.map(block => {
    if (block.startsWith(missing)) return block;
    return block.replace(/^<!--[\s\S]*?-->\s*(?=<rpc(?:\s|>))/, '');
  });
  return { ...section, blocks, incomplete: blocks.some(block => block.startsWith(missing)) };
}

export function xmlBundle(tabs) {
  return tabs.flatMap(tab => [
    ...(tab.note ? [`NOTE: ${tab.note}`] : []),
    ...tab.sections.map(displayXmlSection).map(section => [
      `===== ${section.title} =====`,
      ...(section.incomplete ? ['INCOMPLETE: NETCONF equivalents are not verified for one or more CLI commands.'] : []),
      ...section.blocks,
    ].join('\n\n')),
  ]).join('\n\n');
}
