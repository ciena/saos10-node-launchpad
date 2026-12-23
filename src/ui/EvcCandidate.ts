import { DEVICE_392X, DEVICE_OTHER, PORTS, FIXED_COS, MAP_POLICIES, PFG, type generate } from '../generator/l2evc.js';
import { CFM_EXTRA_FIELDS, CFM_EXTRA_DEFAULTS, cfmOptionActive } from '../generator/cfm-options.js';

type Output = ReturnType<typeof generate>;

const protectedName = (value: string | number | undefined) =>
  value !== undefined && ['remote', 'remote-fd', 'mgmtbr0', 'default-vid-127'].includes(String(value).trim().toLowerCase());

export type EvcRemovalIntent = {
  model: '3984' | '3926';
  fd: string;
  endpoints: [{ port: string; fp: string }, { port: string; fp: string }];
  classifiers: string[];
  association?: { domain: string; name: string };
};

// Removal identifies generated objects independently of create-only parameter support.
export function buildEvcRemovalIntent(out: Output): EvcRemovalIntent | null {
  const model = out.input.device === DEVICE_392X ? '3926' : out.input.device === DEVICE_OTHER ? '3984' : null;
  const fd = out.vars.fd;
  const endpoints: EvcRemovalIntent['endpoints'] = [
    { port: String(out.vars.left.lp), fp: out.vars.left.fp },
    { port: String(out.vars.right.lp), fp: out.vars.right.fp },
  ];
  const association = out.input.cfm.enabled
    ? { domain: out.input.cfm.mdId || out.input.cfm.md, name: out.cfm.ma } : undefined;
  const classifiers = [...new Set([...out.vars.left.classifiers, ...out.vars.right.classifiers])];
  if (!model || !/^[A-Za-z0-9_.-]{1,110}$/.test(fd) || protectedName(fd)
    || endpoints[0].port.toLowerCase() === endpoints[1].port.toLowerCase()
    || endpoints.some(({ port, fp }) => !/^[A-Za-z0-9_.:/-]{1,110}$/.test(port)
      || !/^[A-Za-z0-9_.-]{1,128}$/.test(fp) || protectedName(port) || protectedName(fp)
      || fp !== `fp${port.replace(/\//g, '_')}_${fd}`)
    || (association && (!/^[A-Za-z0-9_.:-]{1,43}$/.test(association.domain)
      || !/^[A-Za-z0-9_.:-]{1,45}$/.test(association.name)
      || protectedName(association.domain) || protectedName(association.name)))) return null;
  if (classifiers.some(name => !/^[A-Za-z0-9_.-]{1,128}$/.test(name) || protectedName(name))) return null;
  return { model, fd, endpoints, classifiers, ...(association ? { association } : {}) };
}

function candidateHasGeneratorErrors(out: Output): boolean {
  return out.warnings.some(warning => warning.level === 'error'
    && !(!out.input.cfm.enabled && warning.field.startsWith('cfm.'))
    && !(out.input.cfm.enabled && warning.field === 'cfm.mdLevel'));
}

function candidateInputIssues(out: Output): string[] {
  const issues: string[] = [];
  if (candidateHasGeneratorErrors(out)) issues.push('Resolve the EVC input errors first.');
  if (out.input.cfm.enabled) {
    const c = out.input.cfm;
    if (!/^[A-Za-z0-9_.:-]{1,45}$/.test(out.cfm.ma)) issues.push('CFM association name must be a CLI-safe name of at most 45 characters.');
    const supported = ['tagVlan', 'tagCount', 'tagTpid', 'tagPcp', 'tagDei', 'innerTpid', 'innerVlan', 'innerPcp', 'innerDei',
      'mdId', 'mdLevel', 'ccmLossNum', 'maMhf', 'maPermission', 'maNameType', 'maWireName', 'staticRemoteMac', 'staticRemoteAdmin',
      'mepAdmin', 'mepInterface', 'mepStatistics', 'cciEnabled', 'fngAlarm', 'fngReset',
      'dmmMeasurementInterval', 'dmmIntervalsStored', 'dmmAlign', 'dmmAlignOffset',
      'slmMeasurementInterval', 'slmIntervalsStored', 'slmAlign', 'slmAlignOffset',
      'dmmSessionId', 'dmmRemoteMep', 'dmmVersion', 'dmmMessagePeriod', 'dmmFdBins', 'dmmIfdvBins', 'dmmFdrBins',
      'slmSessionId', 'slmRemoteMep', 'slmVersion', 'slmMessagePeriod', 'slmAvailabilityInterval',
      'slmFlrMeasurements', 'slmFlrThreshold', 'slmConsecutiveIntervals', 'slmHighFlr',
      'slmForwardThreshold', 'slmBackwardThreshold', 'slmAccelerate',
      'dmmSessionType', 'dmmRepetition', 'dmmStartType', 'dmmStartTime', 'dmmStopType', 'dmmStopTime',
      'slmSessionType', 'slmRepetition', 'slmStartType', 'slmStartTime', 'slmStopType', 'slmStopTime',
      'dmmMaxDelayThreshold', 'dmmAverageDelayThreshold', 'dmmMaxIfdvThreshold', 'dmmAverageIfdvThreshold',
      'dmmDelayProfile', 'dmmIfdvProfile', 'dmmFdrProfile', 'dmmAdvertisementProfile'];
    const unsupported = CFM_EXTRA_FIELDS.filter(field => !supported.includes(field.key)
      && cfmOptionActive(c, field) && c[field.key] !== CFM_EXTRA_DEFAULTS[field.key]);
    if (unsupported.length) issues.push(`Device-bound CCM does not support changed advanced options: ${unsupported.map(field => field.label).join(', ')}.`);
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(out.cfm.fpName)
      || /^(?:remote(?:[-.]|$)|mgmtbr0$|default-vid-127$)/i.test(out.cfm.fpName)) {
      issues.push('CFM interface must be a safe, non-management flow-point name of at most 128 characters.');
    }
    if (c.dmm) {
      if (c.dmmInterval === '3.33ms' && !c.dmmMessagePeriod) {
        issues.push('DMM 3.33 ms cannot be represented by the integer NETCONF model; specify a whole-millisecond override.');
      }
      for (const [label, value, max] of [
        ['delay bin', c.dmmDelayProfile, 45], ['IFDV bin', c.dmmIfdvProfile, 45],
        ['FDR bin', c.dmmFdrProfile, 45], ['advertisement', c.dmmAdvertisementProfile, 110],
      ] as const) {
        if (value && (!/^[A-Za-z0-9_.:-]+$/.test(value) || value.length > max)) {
          issues.push(`The DMM ${label} profile must be a CLI-safe name of at most ${max} characters.`);
        }
      }
    }
  }
  if ((out.input.left.l2cp || out.input.right.l2cp)
    && !/^[A-Za-z0-9_.:-]{1,110}$/.test(out.input.l2cpProfile)) {
    issues.push('The L2CP profile name must be a CLI-safe name of 1-110 characters.');
  }
  if (protectedName(out.vars.fd)) issues.push('The generated forwarding-domain name is reserved for management; do not use it.');
  if (out.vars.fd.length > 110) issues.push('The candidate service name cannot exceed 110 characters.');
  if (out.vars.left.lp.toLowerCase() === out.vars.right.lp.toLowerCase()) {
    issues.push('Select two distinct logical ports.');
  }

  const disabled = (value: string) => !value.trim() || value.trim().toLowerCase() === '(disabled)';
  for (const side of ['left', 'right'] as const) {
    const input = out.input[side], vars = out.vars[side];
    const label = side === 'left' ? 'Left' : 'Right';
    const is392 = out.input.device === DEVICE_392X;
    const hasFixedCos = !disabled(input.fixedCos);
    const hasFrameMap = !disabled(input.frameToCos);
    const hasMapPolicy = input.mapPolicy !== '(none)';
    if (is392 && hasFixedCos && (hasFrameMap || hasMapPolicy)) {
      issues.push(`${label}: 392x logical-port fixed CoS cannot be combined with a frame-to-CoS map or map policy.`);
    } else if (is392 && hasMapPolicy && !['outer-tag', 'dscp'].includes(input.mapPolicy)) {
      issues.push(`${label}: only outer-tag and dscp map policies are documented for 392x logical ports.`);
    } else if (!is392 && hasFixedCos && hasFrameMap) {
      issues.push(`${label}: fixed CoS and a custom frame-to-CoS map cannot both be applied; select one.`);
    } else if (!is392 && hasMapPolicy && !hasFixedCos && !hasFrameMap) {
      issues.push(`${label}: map policy requires a fixed CoS or frame-to-CoS map for device create.`);
    }
    if (input.ingressTpid !== 'tpid-8100'
      && (vars.inOp === 'no-op' || vars.inOp === 'pop-type' || (is392 && vars.inOp === 'stamp-vid-value'))) {
      issues.push(`${label}: the selected ingress TPID is not included with this operation; reset it or choose an operation that uses it.`);
    }
    if (input.egressTpid !== 'tpid-8100' && (vars.egOp === 'no-op' || vars.egOp === 'pop-type')) {
      issues.push(`${label}: the selected egress TPID is not included with this operation; reset it or choose an operation that uses it.`);
    }
    if (vars.fp.length > 128) issues.push(`${label}: the generated flow-point name cannot exceed 128 characters.`);
    if (protectedName(vars.lp)) issues.push(`${label}: the selected logical-port name is reserved for management; do not use it.`);
    if (input.port === 'LAG') {
      if (!/^[A-Za-z0-9_.:-]{1,110}$/.test(vars.lp)) {
        issues.push(`${label}: the LAG name must be a CLI-safe name of 1-110 characters.`);
      }
    } else if (!PORTS.includes(input.port)) issues.push(`${label}: select a listed physical port for the candidate.`);
    for (const [labelName, value] of [['meter profile', input.meter],
      ['frame-to-CoS map', disabled(input.frameToCos) ? '' : input.frameToCos],
      ['CoS-to-frame map', input.cosToFrame]] as const) {
      if (value.trim() && !/^[A-Za-z0-9_.:-]{1,110}$/.test(value)) {
        issues.push(`${label}: the ${labelName} name must be a CLI-safe name of 1-110 characters.`);
      }
    }
    if (!FIXED_COS.includes(input.fixedCos) || !MAP_POLICIES.includes(input.mapPolicy) || !PFG.includes(input.pfg)) {
      issues.push(`${label}: select valid QoS and PFG values.`);
    }
  }
  return issues;
}

export type EvcIntent = {
  shape: `${'3984' | '3926'} ${'UNI' | 'ENNI'}-${'UNI' | 'ENNI'}`;
  forwardingDomain: { name: string; description: string; mode: 'vpls' | 'vpws'; vlanId?: number;
    l2cpProfile?: string; pfgProfile?: 'default-pfg-profile' };
  classifiers: ({ name: string; vlanId: number; vlanMax?: number }
    | { name: 'CLASSIFIER_4097'; kind: 'all-tags' }
    | { name: 'CLASSIFIER_4096'; kind: 'untagged' }
    | { name: 'CLASSIFIER_L2cp'; kind: 'l2cp' })[];
  endpoints: {
    side: 'left' | 'right'; flowPoint: string; logicalPort: string; logicalPortKind?: 'lag'; mtu?: number;
    fixedCos?: number; logicalPortQos?: { mapPolicy?: string; frameToCosMap?: string };
    qos?: { meterProfile?: string; mapPolicy?: string; frameToCosMap?: string;
      cosToFrameMap?: string; pfgGroup?: string }; classifiers: string[];
    ingress: EvcTransform | null; egress: EvcTransform | null;
  }[];
  soam?: { domain: string; association: string; forwardingDomain: string; flowPoint: string;
    localMep: number; direction: 'up' | 'down'; vlanId?: number; tagged?: false;
    ccmInterval?: string; ccmPriority?: number; lowestFault?: string; hwAccel?: true;
    ccmLossNum?: number; maMhf?: string; maPermission?: string; mepAdmin?: boolean;
    cciEnabled?: boolean; fngAlarm?: number; fngReset?: number;
    maNameType?: string; maWireName?: string; staticRemote?: { mepId: number; mac: string; admin: string };
    mepStatistics?: boolean;
    tagTpid?: string; tagPcp?: string; tagDei?: string;
    innerTag?: { vlanId: number; tpid: string; pcp?: string; dei?: string };
    measurements?: { remoteMep: number; dmm: boolean; slm: boolean;
      dmmOptions?: MeasurementOptions; slmOptions?: MeasurementOptions } };
};
type MeasurementOptions = { interval?: string; priority?: number; frameSize?: number; testId?: number;
  measurementInterval?: number; intervalsStored?: number; align?: boolean; alignOffset?: number;
  sessionId?: number; remoteMep?: number; version?: string; messagePeriod?: string;
  fdBins?: number; ifdvBins?: number; fdrBins?: number; availabilityInterval?: number;
  flrMeasurements?: number; flrThreshold?: number; consecutiveIntervals?: number; highFlr?: number;
  forwardThreshold?: number; backwardThreshold?: number; accelerate?: boolean; sessionType?: string; repetition?: number;
  startType?: string; startTime?: string; stopType?: string; stopTime?: string;
  maxDelayThreshold?: number; averageDelayThreshold?: number; maxIfdvThreshold?: number; averageIfdvThreshold?: number;
  delayProfile?: string; ifdvProfile?: string; fdrProfile?: string; advertisementProfile?: string };
type EvcTransform =
  | { name: string; operation: 'pop-type' }
  | { name: string; operation: 'push-vid'; tpid: string; vlanId: number }
  | { name: string; operation: 'stamp-vid-value'; tpid?: string; vlanId: number };

// Draft intent only: it is neither an edit payload nor evidence of target state.
export function buildEvcIntent(out: Output): EvcIntent | null {
  if (candidateInputIssues(out).length) return null;
  const is392 = out.input.device === DEVICE_392X;
  if ((!is392 && out.input.device !== DEVICE_OTHER)
    || !['UNI', 'ENNI'].includes(out.input.left.role) || !['UNI', 'ENNI'].includes(out.input.right.role)) return null;
  const leftRole = out.input.left.role === 'UNI' ? 'UNI' : 'ENNI';
  const rightRole = out.input.right.role === 'UNI' ? 'UNI' : 'ENNI';
  const classifiers = new Map<string, EvcIntent['classifiers'][number]>();
  const endpoints: EvcIntent['endpoints'] = [];
  const disabled = (value: string) => !value.trim() || value.trim().toLowerCase() === '(disabled)';
  const measurementOptions = (kind: 'dmm' | 'slm'): MeasurementOptions | undefined => {
    const c = out.input.cfm;
    const accelerated = kind === 'slm' && c.slmAccelerate === 'true';
    const options = {
      ...(c[`${kind}Interval`] !== '1s' ? { interval: c[`${kind}Interval`] } : {}),
      ...(!accelerated && c[`${kind}Priority`] !== '3' ? { priority: Number(c[`${kind}Priority`]) } : {}),
      ...(!accelerated && c[`${kind}FrameSize`] !== '64' ? { frameSize: Number(c[`${kind}FrameSize`]) } : {}),
      ...(!accelerated && c[`${kind}TestId`] !== '4' ? { testId: Number(c[`${kind}TestId`]) } : {}),
      ...(c[`${kind}MeasurementInterval`] !== '15' ? { measurementInterval: Number(c[`${kind}MeasurementInterval`]) } : {}),
      ...(c[`${kind}IntervalsStored`] !== '32' ? { intervalsStored: Number(c[`${kind}IntervalsStored`]) } : {}),
      ...(c[`${kind}Align`] !== (kind === 'slm') ? { align: c[`${kind}Align`] } : {}),
      ...(c[`${kind}AlignOffset`] !== '0' ? { alignOffset: Number(c[`${kind}AlignOffset`]) } : {}),
      ...(c[`${kind}SessionId`] ? { sessionId: Number(c[`${kind}SessionId`]) } : {}),
      ...(c[`${kind}RemoteMep`] ? { remoteMep: Number(c[`${kind}RemoteMep`]) } : {}),
      ...(c[`${kind}Version`] !== 'Y.1731-2008' ? { version: c[`${kind}Version`] } : {}),
      ...(c[`${kind}MessagePeriod`] ? { messagePeriod: c[`${kind}MessagePeriod`] } : {}),
      ...(c[`${kind}SessionType`] !== 'proactive' ? { sessionType: c[`${kind}SessionType`] } : {}),
      ...(c[`${kind}Repetition`] !== '0' ? { repetition: Number(c[`${kind}Repetition`]) } : {}),
      ...(c[`${kind}StartType`] !== 'immediate'
        ? { startType: c[`${kind}StartType`], startTime: c[`${kind}StartTime`] } : {}),
      ...(c[`${kind}StopType`] !== 'none'
        ? { stopType: c[`${kind}StopType`], stopTime: c[`${kind}StopTime`] } : {}),
      ...(kind === 'dmm' ? {
        ...(c.dmmFdBins !== '3' ? { fdBins: Number(c.dmmFdBins) } : {}),
        ...(c.dmmIfdvBins !== '2' ? { ifdvBins: Number(c.dmmIfdvBins) } : {}),
        ...(c.dmmFdrBins !== '2' ? { fdrBins: Number(c.dmmFdrBins) } : {}),
        ...(c.dmmMaxDelayThreshold ? { maxDelayThreshold: Number(c.dmmMaxDelayThreshold) } : {}),
        ...(c.dmmAverageDelayThreshold ? { averageDelayThreshold: Number(c.dmmAverageDelayThreshold) } : {}),
        ...(c.dmmMaxIfdvThreshold ? { maxIfdvThreshold: Number(c.dmmMaxIfdvThreshold) } : {}),
        ...(c.dmmAverageIfdvThreshold ? { averageIfdvThreshold: Number(c.dmmAverageIfdvThreshold) } : {}),
        ...(c.dmmDelayProfile ? { delayProfile: c.dmmDelayProfile } : {}),
        ...(c.dmmIfdvProfile ? { ifdvProfile: c.dmmIfdvProfile } : {}),
        ...(c.dmmFdrProfile ? { fdrProfile: c.dmmFdrProfile } : {}),
        ...(c.dmmAdvertisementProfile ? { advertisementProfile: c.dmmAdvertisementProfile } : {}),
      } : {
        ...(c.slmAccelerate ? { accelerate: c.slmAccelerate === 'true' } : {}),
        ...(c.slmAvailabilityInterval !== '15' ? { availabilityInterval: Number(c.slmAvailabilityInterval) } : {}),
        ...(c.slmFlrMeasurements !== '10' ? { flrMeasurements: Number(c.slmFlrMeasurements) } : {}),
        ...(c.slmFlrThreshold !== '50000' ? { flrThreshold: Number(c.slmFlrThreshold) } : {}),
        ...(c.slmConsecutiveIntervals !== '10' ? { consecutiveIntervals: Number(c.slmConsecutiveIntervals) } : {}),
        ...(c.slmHighFlr !== '5' ? { highFlr: Number(c.slmHighFlr) } : {}),
        ...(c.slmForwardThreshold !== '0' ? { forwardThreshold: Number(c.slmForwardThreshold) } : {}),
        ...(c.slmBackwardThreshold !== '0' ? { backwardThreshold: Number(c.slmBackwardThreshold) } : {}),
      }),
    };
    return Object.keys(options).length ? options : undefined;
  };
  for (const side of ['left', 'right'] as const) {
    const vars = out.vars[side];
    const input = out.input[side];
    for (const range of out.input[side].allTags || out.input[side].untagged ? [] : vars.ranges) {
      const name = `CLASSIFIER_${range.min}${range.min === range.max ? '' : `-${range.max}`}`;
      const classifier = { name, vlanId: range.min,
        ...(range.min === range.max ? {} : { vlanMax: range.max }) };
      const previous = classifiers.get(name);
      if (previous && JSON.stringify(previous) !== JSON.stringify(classifier)) return null;
      classifiers.set(name, classifier);
    }
    for (const name of vars.classifiers) {
      if (name === 'CLASSIFIER_4097') classifiers.set(name, { name, kind: 'all-tags' });
      if (name === 'CLASSIFIER_4096') classifiers.set(name, { name, kind: 'untagged' });
      if (name === 'CLASSIFIER_L2cp') classifiers.set(name, { name, kind: 'l2cp' });
    }
    const transform = (direction: 'ingress' | 'egress'): EvcTransform | null => {
      const operation = direction === 'ingress' ? vars.inOp : vars.egOp;
      const name = direction === 'ingress' ? vars.inName : vars.egName;
      if (operation === 'no-op') return null;
      if (operation === 'pop-type') return { name, operation };
      if (operation === 'push-vid') return { name, operation,
        tpid: direction === 'ingress' ? vars.inTpid : vars.egTpid,
        vlanId: Number(direction === 'ingress' ? vars.inVid : vars.egVid) };
      if (operation === 'stamp-vid-value') return { name, operation,
        ...(is392 && direction === 'ingress' ? {} : { tpid: direction === 'ingress' ? vars.inTpid : vars.egTpid }),
        vlanId: Number(direction === 'ingress' ? vars.inVid : vars.egVid) };
      throw new Error('Unsupported candidate transform');
    };
    const useMapping = !is392 && (!disabled(input.fixedCos) || !disabled(input.frameToCos));
    const qos = {
      ...(input.meter.trim() ? { meterProfile: input.meter } : {}),
      ...(useMapping && input.mapPolicy !== '(none)' ? { mapPolicy: input.mapPolicy } : {}),
      ...(useMapping ? { frameToCosMap: disabled(input.frameToCos) ? `fixed_${Number(input.fixedCos) * 8}` : input.frameToCos } : {}),
      ...(input.cosToFrame.trim() ? { cosToFrameMap: input.cosToFrame } : {}),
      ...(!disabled(input.pfg) ? { pfgGroup: input.pfg } : {}),
    };
    endpoints.push({ side, flowPoint: vars.fp, logicalPort: vars.lp,
      ...(input.port === 'LAG' ? { logicalPortKind: 'lag' as const } : {}),
      ...(out.input.emitMtu ? { mtu: Number(input.mtu) } : {}),
      ...(is392 && !disabled(input.fixedCos) ? { fixedCos: Number(input.fixedCos) * 8 } : {}),
      ...(is392 && (input.mapPolicy !== '(none)' || !disabled(input.frameToCos)) ? {
        logicalPortQos: {
          ...(input.mapPolicy !== '(none)' ? { mapPolicy: input.mapPolicy } : {}),
          ...(!disabled(input.frameToCos) ? { frameToCosMap: input.frameToCos } : {}),
        },
      } : {}),
      ...(Object.keys(qos).length ? { qos } : {}), classifiers: [...vars.classifiers],
      ingress: transform('ingress'), egress: transform('egress') });
  }
  return {
    shape: `${is392 ? '3926' : '3984'} ${leftRole}-${rightRole}`,
    forwardingDomain: { name: out.vars.fd, description: out.input.serviceName,
      mode: out.input.serviceType === 'ELAN' ? 'vpls' : 'vpws',
      ...(is392 ? { vlanId: Number(out.input.fdSvlan) } : {}),
      ...(out.input.left.l2cp || out.input.right.l2cp ? { l2cpProfile: out.input.l2cpProfile } : {}),
      ...(!disabled(out.input.left.pfg) || !disabled(out.input.right.pfg) ? { pfgProfile: 'default-pfg-profile' as const } : {}) },
    classifiers: [...classifiers.values()],
    endpoints,
    ...(out.input.cfm.enabled ? { soam: {
      domain: out.input.cfm.mdId || out.input.cfm.md, association: out.cfm.ma, forwardingDomain: out.vars.fd,
      flowPoint: out.cfm.fpName, localMep: Number(out.input.cfm.localMep),
      direction: out.input.cfm.direction === 'Up' ? 'up' as const : 'down' as const,
      ...(out.input.cfm.tagged
        ? { vlanId: Number(out.input.cfm.tagVlan || (out.input.cfm.endpoint === 'Left' ? out.vars.left.egVid : out.vars.right.egVid)) }
        : { tagged: false as const }),
      ...(out.input.cfm.tagged && out.input.cfm.tagTpid !== 'tpid-8100' ? { tagTpid: out.input.cfm.tagTpid } : {}),
      ...(out.input.cfm.tagged && out.input.cfm.tagPcp ? { tagPcp: out.input.cfm.tagPcp } : {}),
      ...(out.input.cfm.tagged && out.input.cfm.tagDei ? { tagDei: out.input.cfm.tagDei } : {}),
      ...(out.input.cfm.tagged && out.input.cfm.tagCount === 'double' ? { innerTag: {
        vlanId: Number(out.input.cfm.innerVlan || out.input.cfm.tagVlan
          || (out.input.cfm.endpoint === 'Left' ? out.vars.left.egVid : out.vars.right.egVid)),
        tpid: out.input.cfm.innerTpid,
        ...(out.input.cfm.innerPcp ? { pcp: out.input.cfm.innerPcp } : {}),
        ...(out.input.cfm.innerDei ? { dei: out.input.cfm.innerDei } : {}),
      } } : {}),
      ...(out.input.cfm.ccmInterval !== '1s' ? { ccmInterval: out.input.cfm.ccmInterval } : {}),
      ...(out.input.cfm.ccmPriority !== '3' ? { ccmPriority: Number(out.input.cfm.ccmPriority) } : {}),
      ...(out.input.cfm.lowestFault !== 'remote-mac-error' ? { lowestFault: out.input.cfm.lowestFault } : {}),
      ...(out.input.cfm.ccmLossNum !== '3' ? { ccmLossNum: Number(out.input.cfm.ccmLossNum) } : {}),
      ...(out.input.cfm.maMhf !== 'defer' ? { maMhf: out.input.cfm.maMhf } : {}),
      ...(out.input.cfm.maPermission !== 'defer' ? { maPermission: out.input.cfm.maPermission } : {}),
      ...(out.input.cfm.maNameType !== 'character-string' ? { maNameType: out.input.cfm.maNameType } : {}),
      ...(out.input.cfm.maWireName ? { maWireName: out.input.cfm.maWireName } : {}),
      ...(out.input.cfm.staticRemoteMac ? { staticRemote: { mepId: Number(out.input.cfm.remoteMep),
        mac: out.input.cfm.staticRemoteMac, admin: out.input.cfm.staticRemoteAdmin } } : {}),
      ...(!out.input.cfm.mepAdmin ? { mepAdmin: false } : {}),
      ...(out.input.cfm.mepStatistics ? { mepStatistics: out.input.cfm.mepStatistics === 'true' } : {}),
      ...(!out.input.cfm.cciEnabled ? { cciEnabled: false } : {}),
      ...(out.input.cfm.fngAlarm !== '0' ? { fngAlarm: Number(out.input.cfm.fngAlarm) } : {}),
      ...(out.input.cfm.fngReset !== '1000' ? { fngReset: Number(out.input.cfm.fngReset) } : {}),
      ...(out.input.cfm.hwAccel ? { hwAccel: true as const } : {}),
      ...(out.input.cfm.dmm || out.input.cfm.slm ? { measurements: {
        remoteMep: Number(out.input.cfm.remoteMep), dmm: out.input.cfm.dmm, slm: out.input.cfm.slm,
        ...(out.input.cfm.dmm && measurementOptions('dmm') ? { dmmOptions: measurementOptions('dmm') } : {}),
        ...(out.input.cfm.slm && measurementOptions('slm') ? { slmOptions: measurementOptions('slm') } : {}),
      } } : {}),
    } } : {}),
  };
}

export function candidateIssues(out: Output): string[] {
  const issues = candidateInputIssues(out);
  if (!issues.length && !buildEvcIntent(out)) issues.push('Select a supported 3984 or 3926 candidate.');
  return issues;
}
