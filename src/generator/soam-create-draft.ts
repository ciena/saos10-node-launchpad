import { NETCONF_NS, parseXml, x, type XmlElement } from '@node-net/netconf/core';
import { z } from 'zod';
import { validAbsoluteMeasurementTime } from './measurement-time.ts';

const MEF_CFM = 'http://metroethernetforum.org/ns/yang/mef-cfm';
const CIENA_CFM = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-cfm';
const MEF_PM = 'http://metroethernetforum.org/ns/yang/mef-soam-pm';
const CIENA_PM = 'http://www.ciena.com/ns/yang/ciena-soam-pm';
const name = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(110);
const profileName = z.string().regex(/^[A-Za-z0-9_.:-]+$/).max(110);
const tpid = z.enum(['tpid-8100', 'tpid-88a8', 'tpid-9100']);
const pcp = z.enum(['pcp-0', 'pcp-1', 'pcp-2', 'pcp-3', 'pcp-4', 'pcp-5', 'pcp-6', 'pcp-7']);
const dei = z.enum(['enabled', 'disabled']);
const measurementOptions = z.strictObject({
  interval: z.enum(['3.33ms', '10ms', '100ms', '1s', '10s', '1min', '10min']).optional(),
  priority: z.number().int().min(0).max(7).optional(),
  frameSize: z.number().int().min(64).max(2000).optional(),
  testId: z.number().int().min(0).max(4294967295).optional(),
  measurementInterval: z.number().int().min(1).max(1440).optional(),
  intervalsStored: z.number().int().min(2).max(256).optional(),
  align: z.boolean().optional(),
  alignOffset: z.number().int().min(0).max(525600).optional(),
  sessionId: z.number().int().min(1).max(4294967295).optional(),
  remoteMep: z.number().int().min(1).max(8191).optional(),
  version: z.enum(['Y.1731-2008', 'Y.1731-2011']).optional(),
  messagePeriod: z.string().regex(/^\d+(?:\.\d{1,2})?$/)
    .refine(value => Number(value) >= 3 && Number(value) <= 3600000).optional(),
  fdBins: z.number().int().min(2).max(10).optional(),
  ifdvBins: z.number().int().min(2).max(10).optional(),
  fdrBins: z.number().int().min(2).max(10).optional(),
  availabilityInterval: z.number().int().min(1).max(43200).optional(),
  flrMeasurements: z.number().int().min(10).max(1000000).optional(),
  flrThreshold: z.number().int().min(0).max(100000).optional(),
  consecutiveIntervals: z.number().int().min(1).max(1000).optional(),
  highFlr: z.number().int().min(1).max(1000).optional(),
  forwardThreshold: z.number().int().min(0).max(2147483647).optional(),
  backwardThreshold: z.number().int().min(0).max(2147483647).optional(),
  accelerate: z.boolean().optional(),
  sessionType: z.enum(['proactive', 'on-demand']).optional(),
  repetition: z.number().int().min(0).max(259200000).optional(),
  startType: z.enum(['immediate', 'relative', 'absolute']).optional(),
  startTime: z.string().max(64).optional(),
  stopType: z.enum(['none', 'relative', 'absolute']).optional(),
  stopTime: z.string().max(64).optional(),
  maxDelayThreshold: z.number().int().min(0).max(4294967295).optional(),
  averageDelayThreshold: z.number().int().min(0).max(4294967295).optional(),
  maxIfdvThreshold: z.number().int().min(0).max(4294967295).optional(),
  averageIfdvThreshold: z.number().int().min(0).max(4294967295).optional(),
  delayProfile: profileName.max(45).optional(),
  ifdvProfile: profileName.max(45).optional(),
  fdrProfile: profileName.max(45).optional(),
  advertisementProfile: profileName.optional(),
}).refine(value => Object.keys(value).length > 0);
const validTime = (type: 'relative' | 'absolute', value: string | undefined) => {
  if (!value) return false;
  return type === 'relative' ? /^\d+$/.test(value) && Number(value) <= 4294967295
    : validAbsoluteMeasurementTime(value);
};
const validSchedule = (options?: z.infer<typeof measurementOptions>) => {
  if (!options) return true;
  const start = options.startType ?? 'immediate', stop = options.stopType ?? 'none';
  return (start === 'immediate' ? options.startTime === undefined : validTime(start, options.startTime))
    && (stop === 'none' ? options.stopTime === undefined : validTime(stop, options.stopTime))
    && (options.sessionType === 'on-demand' || (start === 'immediate' && stop === 'none'))
    && (start !== 'absolute' || stop !== 'absolute'
      || Date.parse(options.stopTime!) >= Date.parse(options.startTime!))
    && (!options.repetition || options.repetition >= (options.measurementInterval ?? 15) * 6000);
};
export const soamSchema = z.strictObject({
  domain: z.string().regex(/^[A-Za-z0-9_.:-]{1,43}$/),
  association: z.string().regex(/^[A-Za-z0-9_.:-]{1,45}$/),
  forwardingDomain: name,
  flowPoint: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
    .refine(value => !/^(?:remote(?:[-.]|$)|mgmtbr0$|default-vid-127$)/i.test(value)),
  localMep: z.number().int().min(1).max(8191),
  direction: z.enum(['up', 'down']),
  vlanId: z.number().int().min(1).max(4094).optional(),
  tagged: z.literal(false).optional(),
  tagTpid: tpid.optional(),
  tagPcp: pcp.optional(),
  tagDei: dei.optional(),
  innerTag: z.strictObject({ vlanId: z.number().int().min(1).max(4094), tpid, pcp: pcp.optional(), dei: dei.optional() }).optional(),
  ccmInterval: z.enum(['3.33ms', '10ms', '100ms', '1s', '10s', '1min', '10min']).optional(),
  ccmPriority: z.number().int().min(0).max(7).optional(),
  lowestFault: z.enum(['remote-rdi', 'remote-mac-error', 'remote-invalid-ccm', 'invalid-ccm', 'cross-connect-ccm']).optional(),
  maNameType: z.enum(['primary-vid', 'character-string', 'uint16', 'rfc2685-vpn-id']).optional(),
  maWireName: z.string().regex(/^[A-Za-z0-9_.:+=/-]+$/).max(64).optional(),
  staticRemote: z.strictObject({ mepId: z.number().int().min(1).max(8191),
    mac: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
    admin: z.enum(['enable', 'disable']) }).optional(),
  mepStatistics: z.boolean().optional(),
  ccmLossNum: z.number().int().min(1).max(255).optional(),
  maMhf: z.enum(['none', 'default', 'explicit', 'defer']).optional(),
  maPermission: z.enum(['none', 'chassis', 'manage', 'chassis-manage', 'defer']).optional(),
  mepAdmin: z.boolean().optional(),
  cciEnabled: z.boolean().optional(),
  fngAlarm: z.number().int().min(0).max(3000).optional(),
  fngReset: z.number().int().min(10).max(3000).optional(),
  hwAccel: z.literal(true).optional(),
  measurements: z.strictObject({
    remoteMep: z.number().int().min(1).max(8191),
    dmm: z.boolean(),
    slm: z.boolean(),
    dmmOptions: measurementOptions.optional(),
    slmOptions: measurementOptions.optional(),
  }).refine(value => (value.dmm || value.slm) && (!value.dmmOptions || value.dmm)
    && (!value.slmOptions || value.slm), 'Select the measurement for each option')
    .refine(value => value.slmOptions?.alignOffset === undefined || value.slmOptions.alignOffset <= 1440,
      'SLM alignment offset must not exceed 1440 minutes')
    .refine(value => !value.dmmOptions?.messagePeriod || /^\d+$/.test(value.dmmOptions.messagePeriod),
      'DMM message period must be whole milliseconds')
    .refine(value => value.dmmOptions?.interval !== '3.33ms' || value.dmmOptions.messagePeriod !== undefined,
      'DMM 3.33 ms cannot be represented by the integer NETCONF model; provide a whole-millisecond override')
    .refine(value => !value.dmmOptions || !['availabilityInterval', 'flrMeasurements', 'flrThreshold',
      'consecutiveIntervals', 'highFlr', 'forwardThreshold', 'backwardThreshold', 'accelerate'].some(key => key in value.dmmOptions!),
      'SLM options cannot be used with DMM')
    .refine(value => !value.slmOptions || !['fdBins', 'ifdvBins', 'fdrBins', 'maxDelayThreshold',
      'averageDelayThreshold', 'maxIfdvThreshold', 'averageIfdvThreshold', 'delayProfile',
      'ifdvProfile', 'fdrProfile', 'advertisementProfile'].some(key => key in value.slmOptions!),
      'DMM options cannot be used with SLM')
    .refine(value => validSchedule(value.dmmOptions) && validSchedule(value.slmOptions), 'Invalid measurement schedule')
    .refine(value => !value.slmOptions?.accelerate
      || (value.slmOptions.frameSize === undefined && value.slmOptions.priority === undefined && value.slmOptions.testId === undefined),
      'Accelerated SLM inherits priority and must not specify frame size or test ID')
    .refine(value => (value.slmOptions?.highFlr ?? 5) < (value.slmOptions?.consecutiveIntervals ?? 10),
      'SLM high loss indicators must be fewer than consecutive intervals').optional(),
}).refine(value => {
  const kind = value.maNameType ?? 'character-string';
  const wire = value.maWireName ?? value.association;
  if (kind === 'character-string') return wire.length !== 7 && wire.length <= 45;
  if (kind === 'primary-vid' || kind === 'uint16') {
    return /^\d+$/.test(wire) && Number(wire) <= (kind === 'primary-vid' ? 4094 : 65535)
      && (kind !== 'primary-vid' || Number(wire) >= 1);
  }
  if (wire.length === 7) return true;
  try { return btoa(atob(wire)) === wire && atob(wire).length === 7; } catch { return false; }
}, 'Invalid transmitted maintenance-association name')
  .refine(value => !value.staticRemote || !value.hwAccel, 'Static remote MEP is incompatible with accelerated CCM')
  .refine(value => value.tagged === false
  ? value.vlanId === undefined && value.tagTpid === undefined && value.tagPcp === undefined
    && value.tagDei === undefined && value.innerTag === undefined : value.vlanId !== undefined,
  'Tagged CFM requires a VLAN; untagged CFM must not include one');

const periods = { '3.33ms': '3.33', '10ms': '10', '100ms': '100', '1s': '1000',
  '10s': '10000', '1min': '60000', '10min': '600000' } as const;
function measurement(type: 'dmm' | 'slm', localMep: number, remoteMep: number,
  options?: z.infer<typeof measurementOptions>) {
  const delay = type === 'dmm';
  const period = options?.messagePeriod ?? (options?.interval ? periods[options.interval] : '1000');
  return x(delay ? 'delay-measurements' : 'loss-measurements', { xmlns: MEF_PM },
    x(delay ? 'delay-measurement-config' : 'loss-measurement-config', { xmlns: CIENA_PM },
      x('session-id', options?.sessionId ?? localMep), x('operation-type', 'create'), x('remote-mep-id', options?.remoteMep ?? remoteMep),
      delay ? null : x('measurement-type', 'slm'),
      x('version', options?.version ?? 'Y.1731-2008'), x('message-period', delay || period.includes('.') ? period : `${period}.0`),
      !delay && options?.accelerate ? null : x('priority', options?.priority ?? 3),
      !delay && options?.accelerate ? null : x('frame-size', options?.frameSize ?? 64),
      x('measurement-interval', options?.measurementInterval ?? 15),
      x('number-intervals-stored', options?.intervalsStored ?? 32),
      x('align-measurement-intervals', String(options?.align ?? !delay)),
      x('align-measurement-offset', options?.alignOffset ?? 0),
      ...(delay ? [
        x('bins-per-fd-interval', options?.fdBins ?? 3), x('bins-per-ifdv-interval', options?.ifdvBins ?? 2),
        x('bins-per-fdr-interval', options?.fdrBins ?? 2),
      ] : [
        x('availability-measurement-interval', options?.availabilityInterval ?? 15),
        x('availability-number-consecutive-flr-measurements', options?.flrMeasurements ?? 10),
        x('availability-flr-threshold', options?.flrThreshold ?? 50000),
        x('availability-number-consecutive-intervals', options?.consecutiveIntervals ?? 10),
        x('availability-number-consecutive-high-flr', options?.highFlr ?? 5),
      ]),
      x('session-type', options?.sessionType ?? 'proactive'), x('repetition-period', options?.repetition ?? 0),
      x('start-time-type', options?.startType ?? 'immediate'),
      options?.startTime === undefined ? null : x('start-time', options.startTime),
      x('stop-time-type', options?.stopType ?? 'none'),
      options?.stopTime === undefined ? null : x('stop-time', options.stopTime),
      ...(delay ? [
        options?.maxDelayThreshold === undefined ? null : x('max-frame-delay-two-way-threshold', options.maxDelayThreshold),
        options?.averageDelayThreshold === undefined ? null : x('average-frame-delay-two-way-threshold', options.averageDelayThreshold),
        options?.maxIfdvThreshold === undefined ? null : x('max-inter-frame-delay-variation-two-way-threshold', options.maxIfdvThreshold),
        options?.averageIfdvThreshold === undefined ? null : x('average-inter-frame-delay-variation-two-way-threshold', options.averageIfdvThreshold),
        options?.delayProfile === undefined ? null : x('delay-bins', options.delayProfile),
        options?.ifdvProfile === undefined ? null : x('ifdv-bins', options.ifdvProfile),
        options?.fdrProfile === undefined ? null : x('fdr-bins', options.fdrProfile),
        options?.advertisementProfile === undefined ? null : x('performance-advertisement-profile', options.advertisementProfile),
      ] : []),
      ...(delay ? [] : [x('measured-fl-forward-threshold', options?.forwardThreshold ?? 0),
        x('measured-fl-backward-threshold', options?.backwardThreshold ?? 0)]),
      !delay && options?.accelerate ? null : x('test-id', options?.testId ?? 4),
      options?.accelerate === undefined ? null : x('accelerate', String(options.accelerate))));
}

export function buildSoamCreateDraft(input: unknown) {
  const intent = soamSchema.parse(input);
  if (['remote', 'remote-fd', 'mgmtbr0', 'default-vid-127']
    .includes(intent.forwardingDomain.toLowerCase())) {
    throw new Error('Protected forwarding domain');
  }
  const create = { operation: { ns: NETCONF_NS, prefix: 'nc', value: 'create' } };
  const tag = (vlanId: number | undefined, tpidValue: string, pcpValue?: string, deiValue?: string) => [
    x('tpid', tpidValue), pcpValue === undefined ? null : x('pcp', pcpValue),
    deiValue === undefined ? null : x('dei', deiValue), x('vlanid', vlanId),
  ];
  const xml = x('maintenance-domain', { xmlns: MEF_CFM },
    x('id', intent.domain),
    x('maintenance-association', create,
      x('id', intent.association),
      x('name-type', intent.maNameType ?? 'character-string'),
      x('name', intent.maNameType === 'rfc2685-vpn-id' && (intent.maWireName ?? intent.association).length === 7
        ? btoa(intent.maWireName ?? intent.association) : intent.maWireName ?? intent.association),
      x('ccm-interval', intent.ccmInterval === '3.33ms' ? '3.3ms' : intent.ccmInterval ?? '1s'),
      x('ccm-loss-num', { xmlns: CIENA_CFM }, intent.ccmLossNum ?? 3),
      x('component-list', x('component-id', '1'),
        x('mhf-creation', intent.maMhf ?? 'defer'), x('id-permission', intent.maPermission ?? 'defer'),
        x('fd-name', { xmlns: CIENA_CFM }, intent.forwardingDomain)),
      intent.staticRemote ? x('remote-mep-config', { xmlns: CIENA_CFM },
        x('mep-id', intent.staticRemote.mepId), x('mac-address', intent.staticRemote.mac),
        x('admin-state', intent.staticRemote.admin)) : null,
      x('maintenance-association-end-point',
        x('mep-identifier', intent.localMep),
        x('interface', intent.flowPoint),
        x('direction', intent.direction),
        x('administrative-state', String(intent.mepAdmin ?? true)),
        x('ccm-ltm-priority', intent.ccmPriority ?? 3),
        intent.hwAccel ? x('accelerate', { xmlns: CIENA_CFM }, 'true') : null,
        intent.mepStatistics === undefined ? null
          : x('statistics-collection', { xmlns: CIENA_CFM }, String(intent.mepStatistics)),
        x('continuity-check',
          x('cci-enabled', String(intent.cciEnabled ?? true)),
          x('lowest-fault-priority-defect', intent.lowestFault ?? 'remote-mac-error'),
          x('fng-alarm-time', intent.fngAlarm ?? 0), x('fng-reset-time', intent.fngReset ?? 1000)),
        intent.measurements?.dmm ? measurement('dmm', intent.localMep, intent.measurements.remoteMep, intent.measurements.dmmOptions) : null,
        intent.measurements?.slm ? measurement('slm', intent.localMep, intent.measurements.remoteMep, intent.measurements.slmOptions) : null,
        intent.tagged === false ? null : x('l2-transform', { xmlns: CIENA_CFM },
          ...(intent.innerTag ? [
            x('vtags', x('tag', '1'), ...tag(intent.vlanId, intent.tagTpid ?? 'tpid-8100', intent.tagPcp, intent.tagDei)),
            x('vtags', x('tag', '2'), ...tag(intent.innerTag.vlanId, intent.innerTag.tpid, intent.innerTag.pcp, intent.innerTag.dei)),
          ] : tag(intent.vlanId, intent.tagTpid ?? 'tpid-8100', intent.tagPcp, intent.tagDei)))))).toString();
  return { intent, xml };
}

function containsRequested(actual: XmlElement, expected: XmlElement): boolean {
  if (actual.name !== expected.name || actual.ns !== expected.ns || actual.attributes.length) return false;
  if (actual.elements.length && actual.children.some(child => typeof child === 'string' && child.trim())) return false;
  if (!expected.elements.length) return !actual.elements.length && actual.text() === expected.text();
  const unused = [...actual.elements];
  for (const child of expected.elements) {
    const matches = unused.flatMap((item, index) => containsRequested(item, child) ? [index] : []);
    if (matches.length !== 1) return false;
    unused.splice(matches[0], 1);
  }
  return true;
}

// Checks requested fields only, not forwarding, complete state or device identity.
export function compareReportedSoamFields(evidence: { dataXml?: string; warnings: readonly unknown[] }, input: unknown) {
  const { intent, xml } = buildSoamCreateDraft(input);
  if (!evidence || !Array.isArray(evidence.warnings) || evidence.warnings.length
    || typeof evidence.dataXml !== 'string' || !evidence.dataXml.trim()
    || new TextEncoder().encode(evidence.dataXml).byteLength > 1024 * 1024) {
    throw new Error('SOAM post-read unavailable or warned');
  }
  const data = parseXml(evidence.dataXml, { maxDepth: 64, maxNodes: 20000 });
  if (data.name !== 'data' || data.ns !== NETCONF_NS || data.attributes.length
    || data.children.some(child => typeof child === 'string' && child.trim())) {
    throw new Error('Invalid SOAM post-read');
  }
  const domains = data.elements.filter(item => item.name === 'maintenance-domain');
  if (domains.some(item => item.ns !== MEF_CFM)) throw new Error('Ambiguous SOAM domain inventory');
  const matches = domains.filter(item => item.childrenNamed('id', MEF_CFM).length === 1
    && item.child('id', MEF_CFM)?.text() === intent.domain);
  if (matches.length !== 1) throw new Error('SOAM domain not reported or ambiguous');
  const actual = matches[0].childrenNamed('maintenance-association', MEF_CFM)
    .filter(item => item.childrenNamed('id', MEF_CFM).length === 1
      && item.child('id', MEF_CFM)?.text() === intent.association);
  const expected = parseXml(xml).child('maintenance-association', MEF_CFM);
  if (!expected || actual.length !== 1 || !containsRequested(actual[0], expected)) {
    throw new Error('SOAM post-read is missing or differs from requested fields');
  }
  if (intent.tagged === false) {
    const meps = actual[0].childrenNamed('maintenance-association-end-point', MEF_CFM)
      .filter(item => item.child('mep-identifier', MEF_CFM)?.text() === String(intent.localMep));
    if (meps.length !== 1 || meps[0].elements.some(item => item.name === 'l2-transform')) {
      throw new Error('SOAM post-read reports an unexpected MEP VLAN transform');
    }
  }
  return { reportedRequestedFieldsMatch: true as const };
}
