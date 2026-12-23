import { useRef, useState, type FormEvent } from 'react';
import { ExternalLink, ShieldCheck, X } from 'lucide-react';
import { DEFAULT_SAOS_VERSION, DEFAULT_TRANSLATOR_URL, previewSaosXml, validateSaosCli, type SaosValidation } from '../lib/translator.js';
import { PageHead, Panel } from './components';
import { isRecord, notify } from './state';
import { track } from './track';

const pendingKey = 'snl-config-review';
const releaseOptions = [
  { value: '10_12_00_0228', label: '10.12.00-0228', platforms: ['cn3926', 'cn3984', 'cn5130', 'cn5144', 'cn5162', 'cn5164', 'cn5166', 'cn5170', 'cn5171', 'cn8110', 'cn8112', 'cn8114'] },
  { value: '10_11_02_0199', label: '10.11.02-0199', platforms: ['cn3926', 'cn3984', 'cn5130', 'cn5162', 'cn5164', 'cn5170', 'cn5171', 'cn8110', 'cn8112', 'cn8114'] },
  { value: '10_11_01_0248', label: '10.11.01-0248', platforms: ['cn3984', 'cn5130', 'cn5162', 'cn5164', 'cn5170', 'cn5171', 'cn8110', 'cn8112', 'cn8114'] },
] as const;
const getRelease = (value: string) => releaseOptions.find(option => option.value === value) || releaseOptions[0];
interface PendingReview { cli: string; source: string; platform: string }
const isPendingReview = (value: unknown): value is PendingReview => isRecord(value)
  && typeof value.cli === 'string' && typeof value.source === 'string' && typeof value.platform === 'string';
function readPending(): PendingReview | null {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    sessionStorage.removeItem(pendingKey);
    return isPendingReview(value) ? value : null;
  } catch (error) {
    notify(`Could not restore the pending configuration for review: ${String(error)}`);
    return null;
  }
}

export function ConfigReview() {
  const [pending] = useState(readPending);
  const [requirePlatformSelection] = useState(pending?.platform === '');
  const [cli, setCli] = useState(pending?.cli || '');
  const [priorCli, setPriorCli] = useState('');
  const [source] = useState(pending?.source || 'Pasted configuration');
  const [saosVersion, setSaosVersion] = useState(DEFAULT_SAOS_VERSION);
  const [platform, setPlatform] = useState<string>(() => {
    const platforms = getRelease(DEFAULT_SAOS_VERSION).platforms;
    if (pending?.platform === '') return '';
    return platforms.find(option => option === pending?.platform) || 'cn5164';
  });
  const [result, setResult] = useState<SaosValidation | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewSaosXml>> | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'validation' | 'preview' | null>(null);
  const controller = useRef<AbortController | null>(null);

  async function validate(event: FormEvent) {
    event.preventDefault();
    if (busy || controller.current || !platform) return;
    const request = new AbortController();
    controller.current = request;
    setBusy('validation');
    setError('');
    setResult(null);
    setPreview(null);
    try {
      const verdict = await validateSaosCli({ cli, priorCli, saosVersion, platform, signal: request.signal });
      setResult(verdict);
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(request.signal.aborted && !(reason instanceof Error && reason.name === 'TranslatorSessionCleanupError')
        ? 'Validation cancelled.' : detail);
    } finally {
      controller.current = null;
      setBusy(null);
    }
  }

  async function previewXml() {
    if (busy || controller.current || !platform) return;
    const request = new AbortController();
    controller.current = request;
    setBusy('preview');
    setError('');
    setResult(null);
    setPreview(null);
    try {
      setPreview(await previewSaosXml({ cli, saosVersion, platform, signal: request.signal }));
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(request.signal.aborted && !(reason instanceof Error && reason.name === 'TranslatorSessionCleanupError')
        ? 'XML preview cancelled.' : detail);
    } finally {
      controller.current = null;
      setBusy(null);
    }
  }

  const priorErrors = result?.prior?.[0]?.errors ?? 0;
  const passed = result?.valid && priorErrors === 0;
  return <>
    <PageHead eyebrow="VALIDATE / SAOS10" title="Config Validator"
      description="Run local review first, then optionally validate SAOS10 CLI against the selected release- and platform-specific YANG models."
      actions={<a className="button" href="https://dgwl7tykn828q.cloudfront.net/" target="_blank" rel="noopener noreferrer">
        <ExternalLink size={14} />Open Translator app
      </a>} />
    <form className="config-review" onSubmit={event => void validate(event)}>
      <Panel title="Configuration and target" description={source}>
        <div className="field-grid">
          <div className="input-field">
            <label className="field-label" htmlFor="review-release">SAOS release</label>
            <div className="select-wrap"><select id="review-release" value={saosVersion} disabled={!!busy} onChange={event => {
              const choice = event.target.value;
              track('choose', `review-release = ${choice}`);
              setSaosVersion(choice);
              const availablePlatforms = getRelease(choice).platforms;
              if (platform && !availablePlatforms.some(option => option === platform)) {
                setPlatform(requirePlatformSelection ? '' : availablePlatforms[0]);
              }
              setResult(null);
              setPreview(null);
            }}>
              {releaseOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select></div>
            <div className="field-hint">Choose the release running on the target node. The translator ID uses underscores.</div>
          </div>
          <div className="input-field">
            <label className="field-label" htmlFor="review-platform">Platform</label>
            <div className="select-wrap"><select id="review-platform" value={platform} disabled={!!busy} onChange={event => {
              track('choose', `review-platform = ${event.target.value}`);
              setPlatform(event.target.value);
              setResult(null);
              setPreview(null);
            }}>
              {!platform && <option value="">Select the actual device platform</option>}
              {getRelease(saosVersion).platforms.map(option => <option key={option} value={option}>{option}</option>)}
            </select></div>
            <div className="field-hint">Select the actual device platform. The EVC Creator's device group is not a specific platform.
              Platform controls bootstrap state and YANG feature gates; availability can vary by release.</div>
          </div>
        </div>
        <label className="field-label mt-5" htmlFor="review-cli">SAOS10 CLI configuration</label>
        <textarea id="review-cli" rows={18} spellCheck={false} value={cli} disabled={!!busy} onChange={event => { setCli(event.target.value); setResult(null); setPreview(null); }}
          placeholder={'config\nfds fd CUSTOMER-A mode vpls\n...'} />
        <label className="field-label mt-5" htmlFor="review-prior-cli">Existing configuration for validation (optional)</label>
        <textarea id="review-prior-cli" rows={6} spellCheck={false} value={priorCli} disabled={!!busy}
          onChange={event => { setPriorCli(event.target.value); setResult(null); setPreview(null); }}
          placeholder="Paste verified prerequisite CLI, such as an existing CFM maintenance domain." />
        <p className="field-hint">Used only as assumed prior state for validation; it is not applied or checked against the device.
          Confirm shared prerequisites independently before relying on the result.</p>
        <div className="flex flex-wrap gap-2 mt-4">
          <button className="button primary" type="submit" disabled={!!busy || !cli.trim() || !platform}>
            <ShieldCheck size={14} />{busy === 'validation' ? 'Validating...' : 'Review with SAOS Translator'}
          </button>
          <button className="button" type="button" disabled={!!busy || !cli.trim() || !platform} onClick={() => void previewXml()}>
            {busy === 'preview' ? 'Preparing XML preview...' : 'Preview NETCONF XML (experimental)'}
          </button>
          {busy && <button className="button" type="button" onClick={() => controller.current?.abort()}><X size={14} />Cancel</button>}
          <button className="button" type="button" disabled={!!busy || !cli} onClick={() => { setCli(''); setResult(null); setPreview(null); setError(''); }}>Clear</button>
        </div>
      </Panel>
      <Panel title="Where this review runs">
        <p className="entry-note">The configuration is sent only after you select <strong>Review with SAOS Translator</strong> or <strong>Preview NETCONF XML</strong>, to the Ciena-hosted service at
          {' '}<a className="text-action" href={DEFAULT_TRANSLATOR_URL} target="_blank" rel="noopener noreferrer">{DEFAULT_TRANSLATOR_URL}</a>.
          Prior configuration is sent only for validation, not XML preview. Avoid secrets and management credentials. This page does not connect to a device or save this text as a profile.</p>
        <p className="entry-note mt-3">Local generator checks, YANG validation and hardware evidence are different levels of evidence. A passing YANG result applies only to the selected release and platform; it does not prove that the feature works on a device or has passed a lab test.</p>
        {location.protocol === 'file:' && <p className="note mt-3">Standalone-file generation works offline. Translator validation is an online service, not bundled into this file. Browsers on Mac and PC can use it only when the service permits local-file requests (CORS). If blocked, use <strong>Open Translator app</strong> above and paste your configuration there.</p>}
      </Panel>
      {busy && <p role="status" className="note">Waiting for the SAOS Translator. Its first validation for a release may take longer while the models load.</p>}
      {error && <Panel title="Translator request unavailable" ><p role="alert" className="issue-error">{error}</p></Panel>}
      {(preview?.sessionWarning || result?.sessionWarning) && <p role="alert" className="issue-error">
        {preview?.sessionWarning || result?.sessionWarning}
      </p>}
      {preview && <Panel title="Experimental XML preview">
        <p role="alert" className="issue-error">Preview only: do not apply this XML. Parity is checked by the same translator
          and does not prove equivalence, valid XML, device state or safe execution. No EVC-to-device handoff is available.</p>
        <p className="entry-note mt-3">Conversion validation without prior configuration:
          {' '}{preview.validation.valid ? 'no errors reported' : 'errors reported'}.
          This does not include the optional prior state. Validate prerequisites independently.</p>
        {preview.validation.message && <p className="entry-note mt-3">{preview.validation.message}</p>}
        {preview.validation.details?.length ? <ul className="validation-diagnostics">{preview.validation.details.map((item, index) =>
          <li key={`${item.line}-${item.code}-${index}`}>
            <span className={`diagnostic-severity severity-${item.severity || 'error'}`}>{item.severity || 'error'}</span>
            {item.line ? <span>Line {item.line}</span> : null}
            {item.code && <code>{item.code}</code>}
            <span>{item.message || 'No diagnostic message was provided.'}</span>
          </li>)}</ul> : null}
        <p className="entry-note mt-3">Translator version: {preview.validatorVersion || 'not reported'}; target: SAOS {saosVersion} - {platform}.</p>
        <pre aria-label="Experimental XML preview">{preview.xml}</pre>
      </Panel>}
      {result && <Panel title="Validation evidence" className="validation-result">
        <p role={passed ? 'status' : 'alert'} className={passed ? 'validation-pass' : 'issue-error'}>
          <strong>{passed ? 'YANG validation passed' : 'YANG validation found issues'}</strong>
          {' '}- SAOS {saosVersion} - {platform}
        </p>
        {result.prior && <p className={priorErrors ? 'issue-error mt-3' : 'entry-note mt-3'}>
          Prior configuration: {priorErrors} validation {priorErrors === 1 ? 'error' : 'errors'}.
          This is assumed state, not a device read or proof it has been applied.
        </p>}
        {result.message && <p className="entry-note mt-3">{result.message}</p>}
        {!result.details?.length && <p className="entry-note mt-3">No diagnostics were returned for the submitted configuration. Hardware and lab verification remain unconfirmed.</p>}
        {result.details?.length ? <ul className="validation-diagnostics">{result.details.map((item, index) => <li key={`${item.line}-${item.code}-${index}`}>
          <span className={`diagnostic-severity severity-${item.severity || 'error'}`}>{item.severity || 'error'}</span>
          {item.line ? <span>Line {item.line}</span> : null}
          {item.code && <code>{item.code}</code>}
          <span>{item.message || 'No diagnostic message was provided.'}</span>
          {item.src_line && <pre>{item.src_line}</pre>}
        </li>)}</ul> : null}
        <div className="evidence-classes mt-5" aria-label="Support evidence classification">
          <p><strong>YANG semantic validation</strong><span>{passed ? 'Passed' : 'Diagnostics returned'} - SAOS {saosVersion} - {platform}</span></p>
          <p><strong>Published documentation</strong><span>Not checked by this validation action.</span></p>
          <p><strong>Hardware / lab verification</strong><span>Not checked. No device or lab was contacted.</span></p>
          <p><strong>Feature support conclusion</strong><span>Unclassified. A YANG pass is not proof of hardware support; diagnostics are not automatically an unsupported-feature verdict.</span></p>
        </div>
      </Panel>}
    </form>
  </>;
}
