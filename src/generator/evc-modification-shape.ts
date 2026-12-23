type EvcIntent = {
  shape: string;
  forwardingDomain: { name: string; description: string; mode: 'vpls' | 'vpws'; vlanId?: number };
  endpoints: {
    side: 'left' | 'right'; flowPoint: string; logicalPort: string; classifiers: string[];
    ingress: unknown; egress: unknown;
  }[];
};

type ReferenceChange = { side: 'left' | 'right'; flowPoint: string; before: string; after: string };
type Result = { changes: ReferenceChange[]; error?: never } | { error: string; changes?: never };

// Compares two form-derived candidate intents, not device state or executable operations.
export function compareModificationDrafts(before: EvcIntent, after: EvcIntent): Result {
  if (!['3984 UNI-ENNI', '3926 UNI-UNI'].includes(before.shape)) {
    return { error: 'Modification comparison is unavailable for this candidate shape.' };
  }
  if (before.shape !== after.shape || JSON.stringify(before.forwardingDomain) !== JSON.stringify(after.forwardingDomain)
    || before.endpoints.length !== 2 || after.endpoints.length !== 2) {
    return { error: 'Keep the candidate shape and forwarding domain unchanged.' };
  }
  for (let i = 0; i < 2; i++) {
    const old = before.endpoints[i], next = after.endpoints[i];
    const { classifiers: oldClassifiers, ...oldFields } = old;
    const { classifiers: nextClassifiers, ...nextFields } = next;
    if (JSON.stringify(oldFields) !== JSON.stringify(nextFields)
      || oldClassifiers.length !== 1 || nextClassifiers.length !== 1) {
      return { error: 'Keep flow points, ports and transforms unchanged; only classifier references can differ.' };
    }
  }
  const changes = before.endpoints.flatMap((old, i) => {
    const next = after.endpoints[i];
    return old.classifiers[0] === next.classifiers[0] ? [] :
      [{ side: old.side, flowPoint: old.flowPoint, before: old.classifiers[0], after: next.classifiers[0] }];
  });
  if (!changes.length) return { error: 'Change the candidate VLAN to compare classifier references.' };
  if (before.shape === '3984 UNI-ENNI' && (changes.length !== 1 || changes[0].side !== 'left')) {
    return { error: 'For the 3984 candidate, only the left UNI classifier may change.' };
  }
  if (before.shape === '3926 UNI-UNI' && (changes.length !== 2
    || changes[0].before !== changes[1].before || changes[0].after !== changes[1].after)) {
    return { error: 'For the 3926 candidate, both UNI classifiers must change together to the same VLAN.' };
  }
  return { changes };
}
