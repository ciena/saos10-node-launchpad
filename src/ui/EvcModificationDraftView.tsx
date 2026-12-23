import { useState } from 'react';
import type { EvcIntent } from './EvcCandidate';
import { compareModificationDrafts } from '../generator/evc-modification-shape.ts';

export function EvcModificationDraftView({ intent }: { intent: EvcIntent | null }) {
  const [baseline, setBaseline] = useState<EvcIntent | null>(null);
  const comparison = baseline && intent ? compareModificationDrafts(baseline, intent) : null;
  return <details className="mt-4"><summary>Compare candidate classifier changes</summary>
    <p className="entry-note">Form drafts only, not a device before-state, change plan or executable payload.
      Capture the current candidate, then change its VLAN. The comparison does not establish classifier
      contents, sharing, dependencies, edit order or device behavior. Retain old classifier objects;
      do not delete or alter them based on this comparison.</p>
    <button type="button" className="button button-small" disabled={!intent}
      onClick={() => intent && setBaseline(structuredClone(intent))}>
      {baseline ? 'Replace baseline with current draft' : 'Capture current draft as baseline'}
    </button>
    {baseline && <p>Baseline draft: {baseline.shape}, forwarding domain {baseline.forwardingDomain.name};
      left {baseline.endpoints[0].classifiers[0]}, right {baseline.endpoints[1].classifiers[0]}.</p>}
    {baseline && !intent && <p>Current form is outside the supported candidate shapes or has errors.</p>}
    {comparison?.error && <p>{comparison.error}</p>}
    {comparison?.changes && <>
      <ul>{comparison.changes.map(change => <li key={change.side}>
        {change.side === 'left' ? 'Left' : 'Right'} flow point {change.flowPoint}: baseline draft
        {' '}{change.before}; current draft {change.after}.
        {' '}Candidate reference actions: attach {change.after}; detach {change.before}.
      </li>)}</ul>
      <p>Before any future change, independently check the new classifier and all affected references.
        Action order and edit semantics are unproven. No classifier is created, modified or deleted by this comparison.</p>
    </>}
  </details>;
}
