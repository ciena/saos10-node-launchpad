import { xmlSection } from './xml-output.js';
import { encodePayload } from './sat.js';

const NETCONF = 'urn:ietf:params:xml:ns:netconf:base:1.0';
const SAT = 'http://www.ciena.com/ns/yang/ciena-sat';

function satMerge(content, description, platform = '3984') {
  return [
    `<!-- INCOMPLETE: ${description} is verified only on ${platform} SAOS 10.12.00-0228 with new objects.${content.includes("<custom-payload>") ? " One ASCII payload matched CLI and NETCONF profile readback on a 3984 and a 5170; other payloads and platforms are unverified." : ""} Other SAT operations are missing. Verify ownership and dependencies; merging may modify existing shared resources. -->`,
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
    `    <config><sat xmlns="${SAT}">${content}</sat></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
}

function satRemove(content, description) {
  return [
    `<!-- INCOMPLETE: ${description} tested only on 3984 SAOS 10.12.00-0228. Deletion is non-atomic and fails if absent; confirm ownership and dependencies. Profiles and EMIX sequences may be shared by other tests. Other SAT removal operations are missing. -->`,
    `<rpc xmlns="${NETCONF}" xmlns:nc="${NETCONF}" message-id="1">`,
    '  <edit-config><target><running/></target><default-operation>none</default-operation>',
    `    <config><sat xmlns="${SAT}">${content}</sat></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
}

function satGlobal(state) {
  return [
    `<!-- INCOMPLETE: SAT global ${state} affects all SAT tests on the device. Tested only on 3984 SAOS 10.12.00-0228 with no configured test entities. Coordinate with other users; other required operations may be missing. -->`,
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    '  <edit-config><target><running/></target><default-operation>merge</default-operation><test-option>test-then-set</test-option>',
    `    <config><sat xmlns="${SAT}"><sat-global><admin-state>${state}</admin-state></sat-global></sat></config>`,
    '  </edit-config>',
    '</rpc>',
  ].join('\n');
}

function boundedThroughputSizes(v, minimumSize = 64, maximumCount = 3, maximumBandwidth = 10000, maximumSize = 9000) {
  const sizes = v.frameSizes.split(',');
  if (v.benchmarkType !== 'standard' || !/^[1-9][0-9]*$/.test(String(v.bandwidth))
      || Number(v.bandwidth) > maximumBandwidth || sizes.length > maximumCount
      || sizes.some(size => !/^[1-9][0-9]*$/.test(size) || Number(size) < minimumSize || Number(size) > maximumSize)
      || new Set(sizes).size !== sizes.length) return null;
  return sizes;
}

function testedCustomDuration(v, selected) {
  return v.duration === 'Custom' && selected.length > 0
    && /^\d+$/.test(String(v.customDuration))
    && Number(v.customDuration) >= 15 && Number(v.customDuration) <= 65535;
}

function testedDscp(v, sizes, selected) {
  return Number(v.dscp) === 0 || (v.duration === 'Once' && selected.length > 0
    && Number(v.bandwidth) === 500 && sizes.join(',') === '64,128,9000');
}

export function satXmlGeneratorConfig(out) {
  const v = out.input;
  const operations = new Map();
  const qinqSizes = boundedThroughputSizes(v, 68, 10, 100000, 9800);
  if (!out.errors.length && v.generatorPlatform === 'SAOS10')
    operations.set('sat sat-global admin-state enabled', satGlobal('enabled'));
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && v.benchmarkType === 'y1564' && v.emixSequence === 'Custom'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)
      && (/^[abcdefghvwxu]{1,16}$/.test(v.customFrameMix) && v.customFrameMix.includes('u')
        || /^[abcdefghvwx]{1,16}$/.test(v.customFrameMix) && new Set(v.customFrameMix).size <= 8)) {
    const name = `emix_${v.name}`;
    const size = v.customFrameMix.includes('u') ? ` u-frame-size ${v.customEmixSize}` : '';
    const command = `sat emix-sequence ${name} sequence ${v.customFrameMix}${size}`;
    if (out.generatorConfig.includes(command)) operations.set(command, satMerge(
      `<emix-sequence><name>${name}</name><sequence>${v.customFrameMix}</sequence>${size ? `<u-frame-size>${v.customEmixSize}</u-frame-size>` : ''}</emix-sequence>`, 'this custom EMIX sequence (representative sequences only; verify target mix limits)'));
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && v.benchmarkType === 'outage' && Number(v.vlan) !== 0
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const profile = `prof_${v.name}`;
    const profileCommand = `sat test-profile ${profile} bandwidth 1 excess-bandwidth 0 max-searches 16 max-samples 10 sampling-interval 1 interval tCompletion kpi-profile-name ${v.kpiProfileName} duration tIndefinite dst-mac ${v.reflectorMac} encap-type dot1Q tpid 0x8100 c-pcp "pcp4" c-color green c-vid ${Number(v.vlan)} pdu-type ip dscp 0 src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} source-mac-validation true pcp-validation true color-validation true vid-validation true outage-test true tput-bw-calculation-mode transport frmloss-bw-calculation-mode transport custom-payload "Ciena SAT payload" frame-size 64`;
    if (out.generatorConfig.includes(profileCommand)) operations.set(profileCommand, satMerge([
      `<test-profile><name>${profile}</name><bandwidth>1</bandwidth><excess-bandwidth>0</excess-bandwidth><interval>tCompletion</interval><duration>tIndefinite</duration>`,
      '<frame-size>64</frame-size><max-searches>16</max-searches><max-samples>10</max-samples><sampling-interval>1</sampling-interval>',
      '<vid-validation>true</vid-validation><pcp-validation>true</pcp-validation><color-validation>true</color-validation><source-mac-validation>true</source-mac-validation>',
      `<kpi-profile-name>${v.kpiProfileName}</kpi-profile-name><encap-type>dot1Q</encap-type><pdu-type>ip</pdu-type><dst-mac>${v.reflectorMac}</dst-mac><c-vid>${Number(v.vlan)}</c-vid><c-pcp>pcp4</c-pcp><c-color>green</c-color><tpid>0x8100</tpid><dscp>0</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
      '<custom-payload>Q2llbmEgU0FUIHBheWxvYWQ=</custom-payload><outage-test>true</outage-test><tput-bw-calculation-mode>transport</tput-bw-calculation-mode><frmloss-bw-calculation-mode>transport</frmloss-bw-calculation-mode></test-profile>',
    ].join(''), 'this default outage profile', '5171'));
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const outage = v.benchmarkType === 'outage';
    const cliThresholds = outage ? ' max-num-outages 0 single-outage-max 1 sum-outages-max 2' : '';
    const xmlThresholds = outage ? '<max-num-outages>0</max-num-outages><single-outage-max>1</single-outage-max><sum-outages-max>2</sum-outages-max>' : '';
    const fields = `<throughput>1</throughput><frameloss>1</frameloss><latency>10</latency><pdv>2</pdv>${xmlThresholds}`;
    for (const pcp of ['0', '1', '2', '3', '4', '5', '6', '7']) {
      const command = `sat kpi-profile ${v.kpiProfileName} pcp ${pcp} throughput 1 frameloss 1 latency 10 pdv 2${cliThresholds}`;
      if (out.generatorConfig.includes(command)) operations.set(command, satMerge(
        `<kpi-profile><name>${v.kpiProfileName}</name><pcp><pcp-value>${pcp}</pcp-value>${fields}</pcp></kpi-profile>`, 'this KPI edit'));
    }
    const command = `sat kpi-profile ${v.kpiProfileName} untagged throughput 1 frameloss 1 latency 10 pdv 2${cliThresholds}`;
    if (out.generatorConfig.includes(command)) operations.set(command, satMerge(
      `<kpi-profile><name>${v.kpiProfileName}</name><untagged>${fields}</untagged></kpi-profile>`, 'this untagged KPI edit'));
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && Number(v.vlan) === 0 && v.benchmarkType === 'standard'
      && ['ip', 'ethernet', 'udp-echo'].includes(v.pduType)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const profile = `prof_${v.name}`;
    const sizes = boundedThroughputSizes(v);
    if (sizes) {
      const selected = ['throughput', 'latency', 'frameloss', 'pdv'].filter(type => v.testTypes.includes(type));
      const flags = selected.map(type => `${type}-test true`).join(' ');
      const custom = testedCustomDuration(v, selected);
      const payload = v.customPayload;
      const command = `sat test-profile ${profile} bandwidth ${v.bandwidth} excess-bandwidth 0 max-searches 1 max-samples 10 sampling-interval 1 interval tCompletion kpi-profile-name ${v.kpiProfileName} duration ${custom ? 'tCustom' : 'tOnce'} dst-mac ${v.reflectorMac} encap-type untagged pdu-type ${v.pduType} dscp ${v.dscp} src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} source-mac-validation true pcp-validation true color-validation true vid-validation true ${flags} tput-bw-calculation-mode transport frmloss-bw-calculation-mode transport${payload ? ` custom-payload "${payload}"` : ''}${custom ? ` custom-duration ${v.customDuration}` : ''} frame-size ${sizes.join(' ')}`;
      if (testedDscp(v, sizes, selected) && out.generatorConfig.includes(command)) operations.set(command, satMerge([
        `<test-profile><name>${profile}</name><bandwidth>${v.bandwidth}</bandwidth><excess-bandwidth>0</excess-bandwidth><interval>tCompletion</interval><duration>${custom ? 'tCustom' : 'tOnce'}</duration>${custom ? `<custom-duration>${Number(v.customDuration)}</custom-duration>` : ''}`,
        `${sizes.map(size => `<frame-size>${size}</frame-size>`).join('')}<max-searches>1</max-searches><max-samples>10</max-samples><sampling-interval>1</sampling-interval>`,
        '<vid-validation>true</vid-validation><pcp-validation>true</pcp-validation><color-validation>true</color-validation><source-mac-validation>true</source-mac-validation>',
        `<kpi-profile-name>${v.kpiProfileName}</kpi-profile-name><encap-type>untagged</encap-type><pdu-type>${v.pduType}</pdu-type><dst-mac>${v.reflectorMac}</dst-mac><dscp>${Number(v.dscp)}</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
        `${payload ? `<custom-payload>${encodePayload(payload)}</custom-payload>` : ''}${selected.map(type => `<${type}-test>true</${type}-test>`).join('')}<tput-bw-calculation-mode>transport</tput-bw-calculation-mode><frmloss-bw-calculation-mode>transport</frmloss-bw-calculation-mode></test-profile>`,
      ].join(''), `this untagged SAT profile (${custom ? 'custom duration: 15, 60 and 65535 minutes tested; intermediate values representative; test combinations tested at 60 minutes; parameter cross-combinations representative; ' : ''}${Number(v.dscp) ? 'DSCP 0 and 46 tested with all test-type combinations; DSCP 1, 32 and 63 tested with throughput; other values and cross-combinations are representative; ' : ''}representative rates and frame lists tested; existing frame lists and test flags may retain extra values; separate edits are non-atomic)`));
    }
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10' && v.encapType === 'qinq'
      && v.benchmarkType === 'standard' && ['ip', 'ethernet', 'udp-echo'].includes(v.pduType)
      && (['Once', '15min', '1hr', '6hr', '24hr', 'Indefinite'].includes(v.duration)
        || testedCustomDuration(v, v.testTypes))
      && /^[1-9][0-9]*$/.test(v.bandwidth) && Number(v.bandwidth) <= 100000
      && /^(?:[0-9]|[1-5][0-9]|6[0-3])$/.test(v.dscp) && qinqSizes
      && v.priorityCodePoints.length === 1 && /^pcp[0-7]$/.test(v.priorityCodePoints[0])
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const profile = `prof_${v.name}`;
    const selected = ['throughput', 'latency', 'frameloss', 'pdv'].filter(type => v.testTypes.includes(type));
    const flags = selected.map(type => `${type}-test true`).join(' ');
    const custom = v.duration === 'Custom';
    const duration = custom ? 'tCustom' : `t${v.duration}`;
    const payload = v.customPayload;
    const pcp = v.priorityCodePoints[0];
    const command = `sat test-profile ${profile} bandwidth ${v.bandwidth} excess-bandwidth ${v.excessBandwidth} max-searches ${v.maxSearches} max-samples ${v.maxSamples} sampling-interval ${v.samplingInterval} interval ${v.interval} kpi-profile-name ${v.kpiProfileName} duration ${duration} dst-mac ${v.reflectorMac} encap-type qinq tpid ${v.tpid} s-vid ${Number(v.sVlan)} s-pcp "${pcp}" s-color ${v.color} c-vid ${Number(v.vlan)} c-pcp "${pcp}" c-color ${v.color} pdu-type ${v.pduType} dscp ${v.dscp} src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} source-mac-validation true pcp-validation true color-validation true vid-validation true ${flags} tput-bw-calculation-mode ${v.resultMode} frmloss-bw-calculation-mode ${v.resultMode}${payload ? ` custom-payload "${payload}"` : ''}${custom ? ` custom-duration ${v.customDuration}` : ''} frame-size ${qinqSizes.join(' ')}`;
    if (out.generatorConfig.includes(command)) operations.set(command, satMerge([
      `<test-profile><name>${profile}</name><bandwidth>${v.bandwidth}</bandwidth><excess-bandwidth>${Number(v.excessBandwidth)}</excess-bandwidth><interval>${v.interval}</interval><duration>${duration}</duration>${custom ? `<custom-duration>${Number(v.customDuration)}</custom-duration>` : ''}`,
      `${qinqSizes.map(size => `<frame-size>${size}</frame-size>`).join('')}<max-searches>${Number(v.maxSearches)}</max-searches><max-samples>${Number(v.maxSamples)}</max-samples><sampling-interval>${Number(v.samplingInterval)}</sampling-interval>`,
      '<vid-validation>true</vid-validation><pcp-validation>true</pcp-validation><color-validation>true</color-validation><source-mac-validation>true</source-mac-validation>',
      `<kpi-profile-name>${v.kpiProfileName}</kpi-profile-name><encap-type>qinq</encap-type><pdu-type>${v.pduType}</pdu-type><dst-mac>${v.reflectorMac}</dst-mac><s-vid>${Number(v.sVlan)}</s-vid><s-pcp>${pcp}</s-pcp><s-color>${v.color}</s-color><c-vid>${Number(v.vlan)}</c-vid><c-pcp>${pcp}</c-pcp><c-color>${v.color}</c-color><tpid>${v.tpid}</tpid><dscp>${Number(v.dscp)}</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
      `${payload ? `<custom-payload>${encodePayload(payload)}</custom-payload>` : ''}${selected.map(type => `<${type}-test>true</${type}-test>`).join('')}<tput-bw-calculation-mode>${v.resultMode}</tput-bw-calculation-mode><frmloss-bw-calculation-mode>${v.resultMode}</frmloss-bw-calculation-mode></test-profile>`,
    ].join(''), 'this QinQ SAT profile (representative rates, frame lists, DSCP and custom durations tested; other values and cross-combinations are representative)'));
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && v.benchmarkType !== 'outage'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const profile = `prof_${v.name}`;
    const sizes = boundedThroughputSizes(v);
    if (Number(v.vlan) !== 0 && sizes && ['ip', 'ethernet', 'udp-echo'].includes(v.pduType)) {
      const selected = ['throughput', 'latency', 'frameloss', 'pdv'].filter(type => v.testTypes.includes(type));
      const flags = selected.map(type => `${type}-test true`).join(' ');
      const custom = testedCustomDuration(v, selected);
      const payload = v.customPayload;
      const profileCommand = `sat test-profile ${profile} bandwidth ${v.bandwidth} excess-bandwidth 0 max-searches 1 max-samples 10 sampling-interval 1 interval tCompletion kpi-profile-name ${v.kpiProfileName} duration ${custom ? 'tCustom' : 'tOnce'} dst-mac ${v.reflectorMac} encap-type dot1Q tpid 0x8100 c-pcp "pcp4" c-color green c-vid ${Number(v.vlan)} pdu-type ${v.pduType} dscp ${v.dscp} src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} source-mac-validation true pcp-validation true color-validation true vid-validation true ${flags} tput-bw-calculation-mode transport frmloss-bw-calculation-mode transport${payload ? ` custom-payload "${payload}"` : ''}${custom ? ` custom-duration ${v.customDuration}` : ''} frame-size ${sizes.join(' ')}`;
      if (testedDscp(v, sizes, selected) && out.generatorConfig.includes(profileCommand)) operations.set(profileCommand, satMerge([
        `<test-profile><name>${profile}</name><bandwidth>${v.bandwidth}</bandwidth><excess-bandwidth>0</excess-bandwidth><interval>tCompletion</interval><duration>${custom ? 'tCustom' : 'tOnce'}</duration>${custom ? `<custom-duration>${Number(v.customDuration)}</custom-duration>` : ''}`,
        `${sizes.map(size => `<frame-size>${size}</frame-size>`).join('')}<max-searches>1</max-searches><max-samples>10</max-samples><sampling-interval>1</sampling-interval>`,
        '<vid-validation>true</vid-validation><pcp-validation>true</pcp-validation><color-validation>true</color-validation><source-mac-validation>true</source-mac-validation>',
        `<kpi-profile-name>${v.kpiProfileName}</kpi-profile-name><encap-type>dot1Q</encap-type><pdu-type>${v.pduType}</pdu-type><dst-mac>${v.reflectorMac}</dst-mac><c-vid>${Number(v.vlan)}</c-vid><c-pcp>pcp4</c-pcp><c-color>green</c-color><tpid>0x8100</tpid><dscp>${Number(v.dscp)}</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
        `${payload ? `<custom-payload>${encodePayload(payload)}</custom-payload>` : ''}${selected.map(type => `<${type}-test>true</${type}-test>`).join('')}<tput-bw-calculation-mode>transport</tput-bw-calculation-mode><frmloss-bw-calculation-mode>transport</frmloss-bw-calculation-mode></test-profile>`,
      ].join(''), `this tagged SAT profile (${custom ? 'custom duration: 15, 60 and 65535 minutes tested; intermediate values representative; test combinations tested at 60 minutes; parameter cross-combinations representative; ' : ''}${Number(v.dscp) ? 'DSCP 0 and 46 tested with all test-type combinations; DSCP 1, 32 and 63 tested with throughput, DSCP 45 with latency alone; other values and cross-combinations are representative; ' : ''}representative rates and frame lists tested; existing frame lists and test flags may retain extra values; separate edits are non-atomic)`));
    }
    if (v.benchmarkType === 'rfc2544' || v.benchmarkType === 'y1564') {
      const suite = v.benchmarkType === 'rfc2544' ? 'rfc2544-suite' : 'y1564-suite';
      const searches = v.benchmarkType === 'rfc2544' ? 7 : 16;
      const untagged = Number(v.vlan) === 0;
      const qinq = !untagged && v.encapType === 'qinq'
        && v.benchmarkType === 'y1564' && v.emixSequence === 'y1564-qinq-v4';
      const emixName = qinq ? 'y1564-qinq-v4' : 'y1564';
      const emix = v.benchmarkType === 'y1564' ? ` emix-sequence ${emixName}` : '';
      const encap = untagged ? 'untagged' : qinq
        ? `qinq tpid 0x8100 s-vid ${Number(v.sVlan)} s-pcp "pcp4" s-color green c-vid ${Number(v.vlan)} c-pcp "pcp4" c-color green`
        : `dot1Q tpid 0x8100 c-pcp "pcp4" c-color green c-vid ${Number(v.vlan)}`;
      const encapXml = `<encap-type>${untagged ? 'untagged' : qinq ? 'qinq' : 'dot1Q'}</encap-type>`;
      const tagsXml = untagged ? '' : `${qinq ? `<s-vid>${Number(v.sVlan)}</s-vid><s-pcp>pcp4</s-pcp><s-color>green</s-color>` : ''}<c-vid>${Number(v.vlan)}</c-vid><c-pcp>pcp4</c-pcp><c-color>green</c-color><tpid>0x8100</tpid>`;
      const suiteCommand = `sat test-profile ${profile} bandwidth ${v.bandwidth} excess-bandwidth 0 max-searches ${searches} max-samples 10 sampling-interval 1 interval tCompletion kpi-profile-name ${v.kpiProfileName} duration tOnce dst-mac ${v.reflectorMac} encap-type ${encap} pdu-type ip dscp 0 src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} source-mac-validation true pcp-validation true color-validation true vid-validation true ${suite} true tput-bw-calculation-mode transport frmloss-bw-calculation-mode transport${emix} custom-payload "Ciena SAT payload"`;
      if (out.generatorConfig.includes(suiteCommand)) operations.set(suiteCommand, satMerge([
        `<test-profile><name>${profile}</name><bandwidth>${Number(v.bandwidth)}</bandwidth><excess-bandwidth>0</excess-bandwidth><interval>tCompletion</interval><duration>tOnce</duration>`,
        `<max-searches>${searches}</max-searches><max-samples>10</max-samples><sampling-interval>1</sampling-interval>`,
        '<vid-validation>true</vid-validation><pcp-validation>true</pcp-validation><color-validation>true</color-validation><source-mac-validation>true</source-mac-validation>',
        `<kpi-profile-name>${v.kpiProfileName}</kpi-profile-name>${encapXml}<pdu-type>ip</pdu-type><dst-mac>${v.reflectorMac}</dst-mac>${tagsXml}<dscp>0</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
        `<custom-payload>Q2llbmEgU0FUIHBheWxvYWQ=</custom-payload><${suite}>true</${suite}><tput-bw-calculation-mode>transport</tput-bw-calculation-mode><frmloss-bw-calculation-mode>transport</frmloss-bw-calculation-mode>${emix ? `<emix-sequence>${emixName}</emix-sequence>` : ''}</test-profile>`,
      ].join(''), `this ${v.benchmarkType} SAT profile (representative rates tested; other values are extrapolated)`));
    }
    if (Number(v.vlan) !== 0 && sizes) {
      const selected = ['throughput', 'latency', 'frameloss', 'pdv'].filter(type => v.testTypes.includes(type));
      const flags = selected.map(type => `${type}-test true`).join(' ');
      const defaultProfileCommand = `sat test-profile ${profile} bandwidth ${v.bandwidth} excess-bandwidth ${v.bandwidth} max-searches 1 kpi-profile-name CLI_no_loss_saos10 duration tOnce dst-mac ${v.reflectorMac} encap-type dot1Q c-pcp pcp4 c-vid ${Number(v.vlan)} dscp 0 src-addr ${v.generatorIp} dst-addr ${v.reflectorIp} ${flags} tput-bw-calculation-mode transport frmloss-bw-calculation-mode transport frame-size ${sizes.join(' ')}`;
      if (out.generatorConfig.includes(defaultProfileCommand)) operations.set(defaultProfileCommand, satMerge([
        `<test-profile><name>${profile}</name><bandwidth>${v.bandwidth}</bandwidth><excess-bandwidth>${v.bandwidth}</excess-bandwidth><max-searches>1</max-searches>`,
        '<kpi-profile-name>CLI_no_loss_saos10</kpi-profile-name><duration>tOnce</duration>',
        `<dst-mac>${v.reflectorMac}</dst-mac><encap-type>dot1Q</encap-type><c-pcp>pcp4</c-pcp><c-vid>${Number(v.vlan)}</c-vid><dscp>0</dscp><src-addr>${v.generatorIp}</src-addr><dst-addr>${v.reflectorIp}</dst-addr>`,
        `${selected.map(type => `<${type}-test>true</${type}-test>`).join('')}<tput-bw-calculation-mode>transport</tput-bw-calculation-mode><frmloss-bw-calculation-mode>transport</frmloss-bw-calculation-mode>${sizes.map(size => `<frame-size>${size}</frame-size>`).join('')}</test-profile>`,
      ].join(''), 'this default SAT profile (representative rates, frame lists and test types tested; existing frame lists and test flags may retain extra values; separate edits are non-atomic)'));
    }
  }
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)
      && /^[1-9][0-9]{0,2}$/.test(v.generatorPort) && Number(v.generatorPort) <= 256) {
    const entity = `sat_${v.name}`;
    const command = `sat entity ${entity} port ${v.generatorPort} role generator mode ${v.mode} admin-state enabled`;
    if (['in-service', 'out-of-service', 'evc-out-of-service'].includes(v.mode)
        && out.generatorConfig.includes(command)) operations.set(command, satMerge(
      `<entity><name>${entity}</name><port>${v.generatorPort}</port><role>generator</role><mode>${v.mode}</mode><admin-state>enabled</admin-state></entity>`,
      v.mode === 'in-service' ? 'this generator entity'
        : 'this out-of-service generator entity (configuration only; running a test can disrupt customer traffic on the port or service; verify scope and maintenance approval)'));
    if (/^[1-9][0-9]*$/.test(String(v.generatorHFrameSize))
        && Number(v.generatorHFrameSize) >= 1500 && Number(v.generatorHFrameSize) <= 9000
        && v.mode === 'in-service') {
      const hCommand = `${command} generator-h-frame-size ${v.generatorHFrameSize}`;
      if (out.generatorConfig.includes(hCommand)) operations.set(hCommand, satMerge(
        `<entity><name>${entity}</name><port>${v.generatorPort}</port><role>generator</role><generator-h-frame-size>${v.generatorHFrameSize}</generator-h-frame-size><mode>in-service</mode><admin-state>enabled</admin-state></entity>`,
        'this generator entity with h-frame limit (only 1500 and 9000 tested; verify target and path MTUs; separate edits are non-atomic)'));
    }
    if (v.encapType === 'dot1Q' && Number(v.vlan) > 0) {
      const instanceCommand = `sat test-instance ${v.name} flow-point-id ${v.generatorFlowPoint} profile prof_${v.name} c-vid ${Number(v.vlan)} admin-state enabled`;
      if (out.generatorConfig.includes(instanceCommand)) operations.set(instanceCommand, satMerge(
        `<test-instance><name>${v.name}</name><flow-point-id>${v.generatorFlowPoint}</flow-point-id><profile>prof_${v.name}</profile><c-vid>${Number(v.vlan)}</c-vid><admin-state>enabled</admin-state></test-instance>`, 'this tagged generator instance'));
    }
    if (v.encapType === 'qinq' && Number(v.vlan) > 0) {
      const instanceCommand = `sat test-instance ${v.name} flow-point-id ${v.generatorFlowPoint} profile prof_${v.name} s-vid ${Number(v.sVlan)} c-vid ${Number(v.vlan)} admin-state enabled`;
      if (out.generatorConfig.includes(instanceCommand)) operations.set(instanceCommand, satMerge(
        `<test-instance><name>${v.name}</name><flow-point-id>${v.generatorFlowPoint}</flow-point-id><profile>prof_${v.name}</profile><s-vid>${Number(v.sVlan)}</s-vid><c-vid>${Number(v.vlan)}</c-vid><admin-state>enabled</admin-state></test-instance>`, 'this QinQ generator instance'));
    }
    if (Number(v.vlan) === 0 && v.mode === 'in-service') {
      const instanceCommand = `sat test-instance ${v.name} flow-point-id ${v.generatorFlowPoint} profile prof_${v.name} untagged true admin-state enabled`;
      if (out.generatorConfig.includes(instanceCommand)) operations.set(instanceCommand, satMerge(
        `<test-instance><name>${v.name}</name><flow-point-id>${v.generatorFlowPoint}</flow-point-id><profile>prof_${v.name}</profile><untagged>true</untagged><admin-state>enabled</admin-state></test-instance>`, 'this untagged generator instance (separate edits are non-atomic)'));
    }
  }
  return xmlSection('Configure Generator', v.generatorPlatform, out.generatorConfig, operations);
}

export function satXmlReflectorConfig(out) {
  const v = out.input;
  const operations = new Map();
  if (!out.errors.length && v.reflectorPlatform === 'SAOS10')
    operations.set('sat sat-global admin-state enabled', satGlobal('enabled'));
  if (!out.errors.length && v.reflectorPlatform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)
      && /^[1-9][0-9]{0,2}$/.test(v.reflectorPort) && Number(v.reflectorPort) <= 256) {
    const entity = `sat_${v.name}`;
    const command = `sat entity ${entity} port ${v.reflectorPort} role reflector reflection-level l2-to-l4 assoc-gen-vendor-type ciena reflector-mac-validation true mode ${v.mode} admin-state enabled`;
    if (['in-service', 'out-of-service', 'evc-out-of-service'].includes(v.mode)
        && out.reflectorConfig.includes(command)) operations.set(command, satMerge(
      `<entity><name>${entity}</name><port>${v.reflectorPort}</port><role>reflector</role><assoc-gen-vendor-type>ciena</assoc-gen-vendor-type><reflection-level>l2-to-l4</reflection-level><reflector-mac-validation>true</reflector-mac-validation><mode>${v.mode}</mode><admin-state>enabled</admin-state></entity>`,
      v.mode === 'in-service' ? 'this reflector entity'
        : 'this out-of-service reflector entity (configuration only; running a test can disrupt customer traffic on the port or service; verify scope and maintenance approval)'));
    const instance = `sat test-instance ${v.name} flow-point-id ${v.reflectorFlowPoint} admin-state enabled`;
    if (out.reflectorConfig.includes(instance)) operations.set(instance, satMerge(
      `<test-instance><name>${v.name}</name><flow-point-id>${v.reflectorFlowPoint}</flow-point-id><admin-state>enabled</admin-state></test-instance>`, 'this reflector instance'));
  }
  return xmlSection('Configure Reflector', v.reflectorPlatform, out.reflectorConfig, operations);
}

function satXmlRemoval(out, generator) {
  const v = out.input;
  const platform = generator ? v.generatorPlatform : v.reflectorPlatform;
  const lines = generator ? out.generatorRemove : out.reflectorRemove;
  const title = generator ? 'Remove Generator' : 'Remove Reflector';
  const operations = new Map();
  if (!out.errors.length && platform === 'SAOS10')
    operations.set('sat sat-global admin-state disabled', satGlobal('disabled'));
  if (!out.errors.length && platform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(v.kpiProfileName)) {
    const entity = `sat_${v.name}`;
    for (const [kind, name] of [['test-instance', v.name], ['entity', entity]]) {
      operations.set(`sat ${kind} ${name} admin-state disabled`, satMerge(
        `<${kind}><name>${name}</name><admin-state>disabled</admin-state></${kind}>`, `disabling this ${kind}`));
      operations.set(`no sat ${kind} ${name}`, satRemove(
        `<${kind} nc:operation="delete"><name>${name}</name></${kind}>`, `deleting this ${kind}`));
    }
    if (generator) {
      operations.set(`no sat test-profile prof_${v.name}`, satRemove(
        `<test-profile nc:operation="delete"><name>prof_${v.name}</name></test-profile>`, 'deleting this test profile'));
      operations.set(`no sat kpi-profile "${v.kpiProfileName}"`, satRemove(
        `<kpi-profile nc:operation="delete"><name>${v.kpiProfileName}</name></kpi-profile>`, 'deleting this KPI profile'));
      if (v.benchmarkType === 'y1564' && v.emixSequence === 'Custom')
        operations.set(`no sat emix-sequence emix_${v.name}`, satRemove(
          `<emix-sequence nc:operation="delete"><name>emix_${v.name}</name></emix-sequence>`, 'deleting this EMIX sequence'));
    }
  }
  return xmlSection(title, platform, lines, operations);
}

export const satXmlGeneratorRemoval = out => satXmlRemoval(out, true);
export const satXmlReflectorRemoval = out => satXmlRemoval(out, false);

function satAction(action, name, effect) {
  return [
    `<!-- INCOMPLETE: ${effect} affects the named SAT test. Tested only on 3984 SAOS 10.12.00-0228; verify ownership, prerequisites and target. Inspect the returned status: an RPC reply without rpc-error may still report failure. -->`,
    `<rpc xmlns="${NETCONF}" message-id="1">`,
    `  <${action} xmlns="${SAT}"><test-instance-name>${name}</test-instance-name></${action}>`,
    '</rpc>',
  ].join('\n');
}

export function satXmlGeneratorOps(out, title, lines) {
  const v = out.input;
  const operations = new Map();
  if (!out.errors.length && v.generatorPlatform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    const read = includeResults => [
      `<!-- INCOMPLETE: partial SAT status and counters${includeResults ? v.benchmarkType === 'outage' ? ' plus outage results' : ' plus throughput results' : ''}; complete statistics/results and CLI formatting are not reproduced. Status/counters tested on 3984; outage results tested on 5170 and 5171, SAOS 10.12.00-0228. -->`,
      `<rpc xmlns="${NETCONF}" message-id="1">`,
      `  <get><filter type="subtree"><sat-state xmlns="${SAT}">`,
      `    <gen-test-session-allocation><test-instance-name>${v.name}</test-instance-name></gen-test-session-allocation>`,
      `    <test-instance-statistics><test-instance-name>${v.name}</test-instance-name></test-instance-statistics>`,
      ...(includeResults ? [v.benchmarkType === 'outage'
        ? `    <gen-test-session-outage-results><test-instance-name>${v.name}</test-instance-name></gen-test-session-outage-results>`
        : `    <gen-test-session-throughput-results><test-instance-name>${v.name}</test-instance-name></gen-test-session-throughput-results>`] : []),
      '  </sat-state></filter></get>',
      '</rpc>',
    ].join('\n');
    operations.set(`show sat test-instances test-instance ${v.name} status`, read(false));
    operations.set(`show sat test-instances test-instance ${v.name} statistics`, read(true));
    operations.set(`sat ping test-instances test-instance ${v.name}`,
      satAction('test-instance-connectivity-test', v.name, 'Connectivity testing'));
    operations.set(`sat start test-instances test-instance ${v.name}`,
      satAction('test-instance-start', v.name, 'Starting traffic'));
    operations.set(`sat stop test-instances test-instance ${v.name}`,
      satAction('test-instance-stop', v.name, 'Stopping traffic'));
    operations.set(`clear sat test-instances test-instance ${v.name} statistics`,
      satAction('test-instance-clear-statistics', v.name, 'Clearing results and counters'));
  }
  return xmlSection(title, v.generatorPlatform, lines, operations);
}

export function satXmlReflectorOps(out) {
  const v = out.input;
  const operations = new Map();
  if (!out.errors.length && v.reflectorPlatform === 'SAOS10'
      && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v.name)) {
    operations.set(`show sat test-instances test-instance ${v.name} statistics`, [
      '<!-- INCOMPLETE: partial reflector instance statistics; CLI port type and formatting are not reproduced. Tested on a 3984 SAOS 10.12.00-0228 reflector only. -->',
      `<rpc xmlns="${NETCONF}" message-id="1">`,
      `  <get><filter type="subtree"><sat-state xmlns="${SAT}">`,
      `    <test-instance-statistics><test-instance-name>${v.name}</test-instance-name></test-instance-statistics>`,
      '  </sat-state></filter></get>',
      '</rpc>',
    ].join('\n'));
  }
  return xmlSection('Post-test verification Reflector', v.reflectorPlatform, out.reflectorOps, operations);
}
