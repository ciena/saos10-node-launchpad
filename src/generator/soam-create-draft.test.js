import test from 'node:test';
import assert from 'node:assert/strict';
import { NETCONF_NS, parseXml } from '@node-net/netconf';
import { buildSoamCreateDraft, compareReportedSoamFields } from './soam-create-draft.ts';

const mef = 'http://metroethernetforum.org/ns/yang/mef-cfm';
const ciena = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm';
const input = {
  domain: 'md3', association: 'demo', forwardingDomain: 'demo',
  flowPoint: 'fp1_demo', localMep: 1, direction: 'up', vlanId: 101,
};

test('measurement schedules reject invalid calendar dates and retain valid leap dates', () => {
  for (const kind of ['dmm', 'slm']) for (const boundary of ['start', 'stop']) {
    const options = { sessionType: 'on-demand', [`${boundary}Type`]: 'absolute',
      [`${boundary}Time`]: '2028-02-29T12:00:00+02:00' };
    const request = { ...input, measurements: { remoteMep: 2, dmm: kind === 'dmm', slm: kind === 'slm',
      [`${kind}Options`]: options } };
    assert.ok(buildSoamCreateDraft(request).xml.includes(`<${boundary}-time>2028-02-29T12:00:00+02:00</${boundary}-time>`));
    for (const date of ['2027-02-31T12:00:00Z', '2100-02-29T12:00:00Z']) {
      assert.throws(() => buildSoamCreateDraft({ ...request, measurements: { ...request.measurements,
        [`${kind}Options`]: { ...options, [`${boundary}Time`]: date } } }), /Invalid measurement schedule/);
    }
  }
});

test('CCM draft creates only the association under an existing domain', () => {
  for (const direction of ['up', 'down']) {
    const root = parseXml(buildSoamCreateDraft({ ...input, direction }).xml);
    assert.equal(root.ns, mef);
    assert.equal(root.name, 'maintenance-domain');
    assert.equal(root.child('id', mef).text(), 'md3');
    assert.equal(root.attributes.length, 0);
    const ma = root.child('maintenance-association', mef);
    assert.deepEqual(ma.attributes.map(a => [a.ns, a.name, a.value]), [[NETCONF_NS, 'operation', 'create']]);
    assert.equal(ma.child('id', mef).text(), 'demo');
    assert.equal(ma.child('name-type', mef).text(), 'character-string');
    assert.equal(ma.child('name', mef).text(), 'demo');
    assert.equal(ma.child('ccm-interval', mef).text(), '1s');
    assert.equal(ma.child('ccm-loss-num', ciena).text(), '3');
    const component = ma.child('component-list', mef);
    assert.equal(component.child('component-id', mef).text(), '1');
    assert.equal(component.child('fd-name', ciena).text(), 'demo');
    const mep = ma.child('maintenance-association-end-point', mef);
    for (const [field, expected] of [['mep-identifier', '1'], ['interface', 'fp1_demo'],
      ['direction', direction], ['administrative-state', 'true'], ['ccm-ltm-priority', '3']]) {
      assert.equal(mep.child(field, mef).text(), expected);
    }
    const continuity = mep.child('continuity-check', mef);
    assert.equal(continuity.child('cci-enabled', mef).text(), 'true');
    assert.equal(continuity.child('lowest-fault-priority-defect', mef).text(), 'remote-mac-error');
    const tag = mep.child('l2-transform', ciena);
    assert.equal(tag.child('tpid', ciena).text(), 'tpid-8100');
    assert.equal(tag.child('vlanid', ciena).text(), '101');
  }
});

test('selected default DMM and SLM sessions are included and checked in post-read', () => {
  const pm = 'http://metroethernetforum.org/ns/yang/mef-soam-pm';
  const vendor = 'http://www.ciena.com/ns/yang/ciena-soam-pm';
  for (const [dmm, slm] of [[true, false], [false, true], [true, true]]) {
    const selected = { ...input, measurements: { remoteMep: 2, dmm, slm } };
    const xml = buildSoamCreateDraft(selected).xml;
    const mep = parseXml(xml).child('maintenance-association', mef)
      .child('maintenance-association-end-point', mef);
    for (const [enabled, container, entry] of [
      [dmm, 'delay-measurements', 'delay-measurement-config'],
      [slm, 'loss-measurements', 'loss-measurement-config'],
    ]) {
      const actual = mep.child(container, pm);
      if (!enabled) { assert.equal(actual, undefined); continue; }
      const session = actual.child(entry, vendor);
      assert.equal(session.child('session-id', vendor).text(), '1');
      assert.equal(session.child('remote-mep-id', vendor).text(), '2');
      assert.equal(session.child('test-id', vendor).text(), '4');
      assert.equal(session.child('operation-type', vendor).text(), 'create');
    }
    const reported = xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
    const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${reported}</data>`, warnings: [] };
    assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
    assert.throws(() => compareReportedSoamFields({
      ...evidence, dataXml: evidence.dataXml.replace('<remote-mep-id>2</remote-mep-id>', '<remote-mep-id>3</remote-mep-id>'),
    }, selected));
  }
  for (const measurements of [
    { remoteMep: 0, dmm: true, slm: false },
    { remoteMep: 1, dmm: false, slm: false },
    { remoteMep: 1, dmm: true, slm: false, priority: 7 },
  ]) assert.throws(() => buildSoamCreateDraft({ ...input, measurements }));
});

test('non-default measurement settings are serialized and checked in post-read', () => {
  const selected = { ...input, measurements: { remoteMep: 2, dmm: true, slm: true,
    dmmOptions: { interval: '10s', priority: 5, frameSize: 128, testId: 6 },
    slmOptions: { interval: '100ms', priority: 4, frameSize: 256, testId: 7 } } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const changed of [
    evidence.dataXml.replace('<message-period>10000</message-period>', '<message-period>1000</message-period>'),
    evidence.dataXml.replace('<test-id>7</test-id>', '<test-id>4</test-id>'),
  ]) assert.throws(() => compareReportedSoamFields({ ...evidence, dataXml: changed }, selected));
  assert.throws(() => buildSoamCreateDraft({ ...input,
    measurements: { remoteMep: 2, dmm: false, slm: true, dmmOptions: { priority: 5 } } }));
});

test('measurement interval and alignment options are independently validated and checked', () => {
  const selected = { ...input, measurements: { remoteMep: 2, dmm: true, slm: true,
    dmmOptions: { measurementInterval: 30, intervalsStored: 64, align: true, alignOffset: 100 },
    slmOptions: { measurementInterval: 20, intervalsStored: 40, align: false, alignOffset: 10 } } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const [field, value, other] of [
    ['measurement-interval', '30', '15'], ['number-intervals-stored', '40', '32'],
    ['align-measurement-intervals', 'false', 'true'], ['align-measurement-offset', '100', '0'],
  ]) {
    assert.throws(() => compareReportedSoamFields({ ...evidence,
      dataXml: evidence.dataXml.replace(`<${field}>${value}</${field}>`, `<${field}>${other}</${field}>`) }, selected), field);
  }
  for (const [kind, options] of [['dmmOptions', { measurementInterval: 0 }],
    ['slmOptions', { intervalsStored: 257 }], ['dmmOptions', { align: 'false' }],
    ['slmOptions', { alignOffset: 1441 }], ['dmmOptions', { alignOffset: 525601 }]]) {
    assert.throws(() => buildSoamCreateDraft({ ...input,
      measurements: { remoteMep: 2, dmm: true, slm: true, [kind]: options } }));
  }
});

test('measurement overrides and type-specific parameters are validated and post-read checked', () => {
  const selected = { ...input, measurements: { remoteMep: 2, dmm: true, slm: true,
    dmmOptions: { sessionId: 23, remoteMep: 9, version: 'Y.1731-2011', messagePeriod: '250',
      fdBins: 4, ifdvBins: 5, fdrBins: 6 },
    slmOptions: { sessionId: 24, remoteMep: 10, messagePeriod: '3.25', availabilityInterval: 30,
      flrMeasurements: 20, flrThreshold: 100, consecutiveIntervals: 12, highFlr: 3,
      forwardThreshold: 7, backwardThreshold: 8 } } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const [field, value, other] of [['session-id', '23', '1'], ['remote-mep-id', '10', '2'],
    ['message-period', '3.25', '3.0'], ['bins-per-fdr-interval', '6', '2'],
    ['availability-flr-threshold', '100', '50000'], ['measured-fl-backward-threshold', '8', '0']]) {
    assert.throws(() => compareReportedSoamFields({ ...evidence,
      dataXml: evidence.dataXml.replace(`<${field}>${value}</${field}>`, `<${field}>${other}</${field}>`) }, selected), field);
  }
  for (const [kind, options] of [['dmmOptions', { messagePeriod: '3.33' }],
    ['dmmOptions', { interval: '3.33ms' }],
    ['slmOptions', { messagePeriod: '2.99' }], ['dmmOptions', { highFlr: 3 }],
    ['slmOptions', { fdBins: 3 }], ['slmOptions', { highFlr: 10 }],
    ['dmmOptions', { sessionId: 0 }], ['slmOptions', { remoteMep: 8192 }]]) {
    assert.throws(() => buildSoamCreateDraft({ ...input,
      measurements: { remoteMep: 2, dmm: true, slm: true, [kind]: options } }));
  }
});

test('scheduled measurements and delay thresholds are checked against post-read', () => {
  const selected = { ...input, measurements: { remoteMep: 2, dmm: true, slm: true,
    dmmOptions: { sessionType: 'on-demand', startType: 'relative', startTime: '100', stopType: 'relative',
      stopTime: '6000', repetition: 90000, maxDelayThreshold: 0, averageIfdvThreshold: 13,
      delayProfile: 'delay:1' },
    slmOptions: { sessionType: 'on-demand', startType: 'absolute', startTime: '2027-01-01T00:00:00Z',
      stopType: 'absolute', stopTime: '2027-01-01T01:00:00Z' } } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const [field, value, other] of [['start-time', '100', '101'], ['repetition-period', '90000', '0'],
    ['max-frame-delay-two-way-threshold', '0', '1'], ['delay-bins', 'delay:1', 'delay:2']]) {
    assert.throws(() => compareReportedSoamFields({ ...evidence,
      dataXml: evidence.dataXml.replace(`<${field}>${value}</${field}>`, `<${field}>${other}</${field}>`) }, selected), field);
  }
  for (const options of [{ startType: 'relative', startTime: '1' },
    { sessionType: 'on-demand', startType: 'relative' },
    { sessionType: 'on-demand', startType: 'relative', startTime: '4294967296' },
    { sessionType: 'on-demand', startType: 'absolute', startTime: '2027-01-01T00:00:00Z',
      stopType: 'absolute', stopTime: '2026-01-01T00:00:00Z' },
    { repetition: 1 }, { delayProfile: 'x'.repeat(46) }]) {
    assert.throws(() => buildSoamCreateDraft({ ...input,
      measurements: { remoteMep: 2, dmm: true, slm: false, dmmOptions: options } }));
  }
});

test('accelerated SLM sends no hardware-fixed fields and checks acceleration', () => {
  const selected = { ...input, measurements: { remoteMep: 2, dmm: false, slm: true,
    slmOptions: { accelerate: true } } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.match(xml, /<accelerate>true<\/accelerate>/);
  assert.doesNotMatch(xml, /<priority>|<frame-size>|<test-id>/);
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  assert.throws(() => compareReportedSoamFields({ ...evidence,
    dataXml: evidence.dataXml.replace('<accelerate>true</accelerate>', '<accelerate>false</accelerate>') }, selected));
  assert.throws(() => buildSoamCreateDraft({ ...input,
    measurements: { remoteMep: 2, dmm: false, slm: true, slmOptions: { accelerate: true, testId: 1 } } }));
});

test('CCM draft rejects invalid, protected and unsupported fields', () => {
  for (const changed of [
    { domain: 'bad name' }, { association: 'bad name' }, { forwardingDomain: 'remote-fd' },
    { flowPoint: 'remote-fp7' }, { localMep: 0 }, { localMep: 8192 },
    { direction: 'sideways' }, { vlanId: 0 }, { vlanId: 4095 }, { dmm: true },
  ]) {
    assert.throws(() => buildSoamCreateDraft({ ...input, ...changed }));
  }
});

test('untagged and non-default CCM fields are checked in post-read', () => {
  const { vlanId, ...withoutVlan } = input;
  const selected = { ...withoutVlan, tagged: false, ccmInterval: '10s', ccmPriority: 5,
    lowestFault: 'remote-rdi', hwAccel: true };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const changed of [
    evidence.dataXml.replace('<ccm-interval>10s</ccm-interval>', '<ccm-interval>1s</ccm-interval>'),
    evidence.dataXml.replace('<ccm-ltm-priority>5</ccm-ltm-priority>', '<ccm-ltm-priority>3</ccm-ltm-priority>'),
    evidence.dataXml.replace('</maintenance-association-end-point>', `<l2-transform xmlns="${ciena}"><vlanid>101</vlanid></l2-transform></maintenance-association-end-point>`),
  ]) assert.throws(() => compareReportedSoamFields({ ...evidence, dataXml: changed }, selected));
  assert.throws(() => buildSoamCreateDraft({ ...input, tagged: false }));
  assert.match(buildSoamCreateDraft({ ...input, ccmInterval: '3.33ms' }).xml, /<ccm-interval>3\.3ms<\/ccm-interval>/);
});

test('association and continuity settings are validated and checked in post-read', () => {
  const selected = { ...input, ccmLossNum: 5, maMhf: 'explicit', maPermission: 'chassis-manage',
    mepAdmin: false, cciEnabled: false, fngAlarm: 250, fngReset: 1200 };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  for (const [field, value, other] of [
    ['ccm-loss-num', '5', '3'], ['mhf-creation', 'explicit', 'defer'],
    ['id-permission', 'chassis-manage', 'defer'], ['administrative-state', 'false', 'true'],
    ['cci-enabled', 'false', 'true'], ['fng-alarm-time', '250', '0'], ['fng-reset-time', '1200', '1000'],
  ]) {
    assert.throws(() => compareReportedSoamFields({ ...evidence,
      dataXml: evidence.dataXml.replace(`>${value}</${field}>`, `>${other}</${field}>`) }, selected), field);
  }
  for (const changed of [{ ccmLossNum: 0 }, { ccmLossNum: 256 }, { maMhf: 'invalid' },
    { maPermission: 'invalid' }, { mepAdmin: 'false' }, { cciEnabled: 'false' },
    { fngAlarm: 3001 }, { fngReset: 9 }]) {
    assert.throws(() => buildSoamCreateDraft({ ...input, ...changed }));
  }
});

test('association names, static remote and accelerated statistics are validated and compared', () => {
  const selected = { ...input, maNameType: 'rfc2685-vpn-id', maWireName: 'abcdefg',
    staticRemote: { mepId: 9, mac: '02:00:00:00:00:09', admin: 'disable' } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.match(xml, /<name>YWJjZGVmZw==<\/name>/);
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  assert.throws(() => compareReportedSoamFields({ ...evidence,
    dataXml: evidence.dataXml.replace('<mep-id>9</mep-id>', '<mep-id>10</mep-id>') }, selected));
  assert.match(buildSoamCreateDraft({ ...input, hwAccel: true, mepStatistics: true }).xml,
    /<statistics-collection[^>]*>true<\/statistics-collection>/);
  for (const change of [{ maNameType: 'primary-vid', maWireName: '0' },
    { maNameType: 'uint16', maWireName: '65536' }, { maNameType: 'rfc2685-vpn-id', maWireName: 'bad' },
    { staticRemote: { mepId: 9, mac: 'bad', admin: 'enable' } },
    { staticRemote: selected.staticRemote, hwAccel: true }]) {
    assert.throws(() => buildSoamCreateDraft({ ...input, ...change }));
  }
});

test('double-tagged CFM checks both tags and rejects tags on an untagged MEP', () => {
  const selected = { ...input, tagTpid: 'tpid-88a8', tagPcp: 'pcp-3',
    innerTag: { tpid: 'tpid-9100', vlanId: 103, pcp: 'pcp-5', dei: 'disabled' } };
  const xml = buildSoamCreateDraft(selected).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.equal(compareReportedSoamFields(evidence, selected).reportedRequestedFieldsMatch, true);
  assert.throws(() => compareReportedSoamFields({ ...evidence,
    dataXml: evidence.dataXml.replace('<vlanid>103</vlanid>', '<vlanid>104</vlanid>') }, selected));
  assert.throws(() => buildSoamCreateDraft({ ...selected, tagged: false, vlanId: undefined }));
});

test('CCM post-read checks requested fields and rejects missing or mismatched evidence', () => {
  const xml = buildSoamCreateDraft(input).xml.replace(' xmlns:nc="urn:ietf:params:xml:ns:netconf:base:1.0" nc:operation="create"', '');
  const evidence = { dataXml: `<data xmlns="${NETCONF_NS}">${xml}</data>`, warnings: [] };
  assert.deepEqual(compareReportedSoamFields(evidence, input), { reportedRequestedFieldsMatch: true });
  for (const bad of [
    { ...evidence, warnings: ['warning'] },
    { ...evidence, dataXml: evidence.dataXml.replace('<vlanid>101</vlanid>', '<vlanid>102</vlanid>') },
    { ...evidence, dataXml: evidence.dataXml.replace('<interface>fp1_demo</interface>', '') },
    { ...evidence, dataXml: `<data xmlns="${NETCONF_NS}">${xml}${xml}</data>` },
  ]) {
    assert.throws(() => compareReportedSoamFields(bad, input));
  }
});
