import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ArrowDown, ArrowUp, Download, FileUp, Plus, Server, Trash2, X } from 'lucide-react';
import {
  OFFLINE_EXTENSIONS, buildRows, decodeCapture, extractConfigLines, defaultOutputName, parseIpList, parseNode, toCsv,
} from '../lib/multicfg.js';
import { PageHead, Panel } from './components';
import { downloadFile, notify } from './state';
import { track } from './track';
import { desktopAvailable, desktopMultiCfg, desktopMultiCfgCancel } from './DesktopTransport';
import { nodeLabel, rememberNode, useNodeList } from './NodeList';

// Same limits as the TBForge Multi Config Aggregator web page.
const MAX_FILES = 100;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const PREVIEW_ROWS = 300;

type Capture = { id: number; name: string; text: string; bytes: number; targetIp: string | null; origin: 'file' | 'paste' | 'node' };

const columnLetter = (index: number) => {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
};
const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const extension = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot).toLowerCase() : ''; };

export function MultiCfgAgg() {
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [preferIpv6, setPreferIpv6] = useState(false);
  const [pasteName, setPasteName] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [loadWarnings, setLoadWarnings] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const nextId = useRef(1);
  const fileInput = useRef<HTMLInputElement>(null);

  const nodes = useMemo(() => captures.map(capture =>
    parseNode(capture.text, { source: capture.name, targetIp: capture.targetIp, preferIpv6 })), [captures, preferIpv6]);
  const rows = useMemo(() => nodes.length ? buildRows(nodes) : [], [nodes]);
  const parseWarnings = nodes.flatMap(node => node.errors);
  const totalBytes = captures.reduce((sum, capture) => sum + capture.bytes, 0);

  function add(items: Omit<Capture, 'id'>[]) {
    setCaptures(current => [...current, ...items.map(item => ({ ...item, id: nextId.current++ }))]);
  }

  async function addFiles(list: FileList | File[]) {
    const files = [...list];
    const warnings: string[] = [];
    const accepted: Omit<Capture, 'id'>[] = [];
    let count = captures.length;
    let bytes = totalBytes;
    for (const file of files) {
      if (!OFFLINE_EXTENSIONS.includes(extension(file.name))) { warnings.push(`${file.name}: skipped (use ${OFFLINE_EXTENSIONS.join(', ')} files)`); continue; }
      if (count >= MAX_FILES) { warnings.push(`${file.name}: skipped (limit is ${MAX_FILES} captures)`); continue; }
      if (file.size > MAX_FILE_BYTES) { warnings.push(`${file.name}: skipped (larger than 25 MB)`); continue; }
      if (bytes + file.size > MAX_TOTAL_BYTES) { warnings.push(`${file.name}: skipped (total would exceed 100 MB)`); continue; }
      accepted.push({ name: file.name, text: decodeCapture(await file.arrayBuffer()), bytes: file.size, targetIp: null, origin: 'file' });
      count++;
      bytes += file.size;
    }
    setLoadWarnings(warnings);
    if (accepted.length) {
      track('choose', `multicfg-files = ${accepted.length}`);
      add(accepted);
    }
  }

  function addPaste() {
    const text = pasteText;
    if (!text.trim()) return;
    const bytes = new TextEncoder().encode(text).length;
    if (captures.length >= MAX_FILES || totalBytes + bytes > MAX_TOTAL_BYTES) {
      setLoadWarnings([`Pasted configuration skipped (limits are ${MAX_FILES} captures and 100 MB total)`]);
      return;
    }
    const name = pasteName.trim() || `pasted-${captures.filter(capture => capture.origin === 'paste').length + 1}.txt`;
    add([{ name, text, bytes, targetIp: null, origin: 'paste' }]);
    setPasteText('');
    setPasteName('');
    setLoadWarnings([]);
  }

  function move(index: number, offset: number) {
    setCaptures(current => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(index + offset, 0, item);
      return next;
    });
  }

  function download() {
    if (!nodes.length) return;
    track('download', 'multicfg-csv');
    downloadFile(defaultOutputName(nodes.length), toCsv(rows), 'text/csv');
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length) void addFiles(event.dataTransfer.files);
  }

  const preview = rows.slice(0, PREVIEW_ROWS);
  return <>
    <PageHead eyebrow="VALIDATE / SAOS10" title="MultiCFG Agg"
      description="Line up the running configurations of several SAOS 10 nodes side by side, one column per node, grouped by feature section, and download the result as a CSV."
      actions={<button className="button primary" disabled={!nodes.length} onClick={download}><Download size={14} />Download CSV</button>} />
    <div className="multicfg">
      <Panel title="Load captures" description={<>Add <code>show running-config</code> or <code>show running-config excluding-bootstrap</code> output, as plain configs or full session logs. Everything stays in this browser.</>}>
        <div className={`multicfg-drop${dragging ? ' dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)} onDrop={onDrop}>
          <FileUp size={20} aria-hidden />
          <p>Drop capture files here, or</p>
          <button type="button" className="button" onClick={() => fileInput.current?.click()}>Choose files</button>
          <input ref={fileInput} type="file" multiple hidden accept={OFFLINE_EXTENSIONS.join(',')} aria-label="Capture files"
            onChange={event => { if (event.target.files) void addFiles(event.target.files); event.target.value = ''; }} />
          <p className="field-hint">{OFFLINE_EXTENSIONS.join(', ')} files; up to {MAX_FILES} captures, 25 MB each, 100 MB in total.</p>
        </div>
        <details className="multicfg-paste">
          <summary>Paste a configuration</summary>
          <div className="input-field mt-4"><label className="field-label" htmlFor="multicfg-paste-name">Name (used as the source row)</label>
            <input id="multicfg-paste-name" value={pasteName} placeholder="node-a.txt" onChange={event => setPasteName(event.target.value)} /></div>
          <div className="input-field mt-4"><label className="field-label" htmlFor="multicfg-paste-text">Configuration or session log</label>
            <textarea id="multicfg-paste-text" rows={8} value={pasteText} spellCheck={false} onChange={event => setPasteText(event.target.value)} /></div>
          <button type="button" className="button mt-4" disabled={!pasteText.trim()} onClick={addPaste}><Plus size={14} />Add configuration</button>
        </details>
        <Warnings title="Some files were not added" items={loadWarnings} />
      </Panel>
      {desktopAvailable() && <OnlinePull disabled={captures.length >= MAX_FILES} onPulled={add} />}
      <Panel title={`Nodes (${captures.length})`} description="Each capture becomes one CSV column, in this order."
        actions={captures.length > 0 ? <button className="button" onClick={() => { if (window.confirm('Remove all captures?')) setCaptures([]); }}><X size={14} />Clear all</button> : undefined}>
        {captures.length === 0 ? <p className="entry-note">No captures loaded yet.</p> : <ol className="multicfg-nodes">
          {captures.map((capture, index) => <li key={capture.id}>
            <span className="multicfg-col">{columnLetter(index)}</span>
            <span className="multicfg-node-name"><strong>{nodes[index]?.hostname || nodes[index]?.label}</strong>
              <small>{capture.name}{capture.origin === 'node' ? ' (pulled live)' : ''} - {size(capture.bytes)} - {nodes[index]?.configLines.length ?? 0} config lines{nodes[index]?.displayIp ? ` - ${nodes[index].displayIp}` : ''}</small></span>
            <span className="multicfg-node-actions">
              <button className="icon-button" aria-label={`Move ${capture.name} up`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
              <button className="icon-button" aria-label={`Move ${capture.name} down`} disabled={index === captures.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
              <button className="icon-button" aria-label={`Remove ${capture.name}`} onClick={() => setCaptures(current => current.filter(item => item.id !== capture.id))}><Trash2 size={14} /></button>
            </span>
          </li>)}
        </ol>}
        <label className="check-label mt-4"><input type="checkbox" checked={preferIpv6} onChange={event => setPreferIpv6(event.target.checked)} />Prefer IPv6 for the displayed node IP</label>
        <Warnings title="Check these captures" items={parseWarnings} />
      </Panel>
      {rows.length > 0 && <Panel title="Aggregated view" description={rows.length > PREVIEW_ROWS
        ? `Showing the first ${PREVIEW_ROWS} of ${rows.length} rows. Download the CSV for the full table.` : `${rows.length} rows.`}>
        <div className="multicfg-table-wrap"><table className="multicfg-table">
          <thead><tr><th>#</th>{nodes.map((_node, index) => <th key={index}>{columnLetter(index)}</th>)}</tr></thead>
          <tbody>{preview.map((row, index) => {
            const section = row.some(cell => cell.startsWith('# --- '));
            return <tr key={index} className={index < 4 ? 'multicfg-head-row' : section ? 'multicfg-section-row' : undefined}>
              <td>{index + 1}</td>{row.map((cell, column) => <td key={column}>{cell}</td>)}
            </tr>;
          })}</tbody>
        </table></div>
      </Panel>}
    </div>
  </>;
}

function Warnings({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return <div className="issues" role="status"><div className="issue-warning"><strong>{title}</strong>
    <ul>{items.map((message, index) => <li key={index}>{message}</li>)}</ul></div></div>;
}

function OnlinePull({ disabled, onPulled }: { disabled: boolean; onPulled: (items: Omit<Capture, 'id'>[]) => void }) {
  const saved = useNodeList();
  const [targets, setTargets] = useState('');
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [chosenDevices, setChosenDevices] = useState<string[]>([]);
  const [customCredentials, setCustomCredentials] = useState(false);
  const [username, setUsername] = useState('diag');
  const [password, setPassword] = useState('');
  const [withDefaults, setWithDefaults] = useState(false);
  const [timeout, setTimeoutSeconds] = useState(15);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const request = useRef('');

  useEffect(() => {
    let live = true;
    window.snliDesktop?.devices().then(value => {
      const list = (value as { devices?: unknown }).devices;
      if (live && Array.isArray(list)) setDevices(list.filter((item): item is { deviceId: string; label: string } =>
        typeof item?.deviceId === 'string' && typeof item?.label === 'string'));
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => () => { if (request.current) void desktopMultiCfgCancel(request.current); }, []);

  async function pull() {
    const ips = parseIpList(targets);
    if (!ips.length && !chosenDevices.length) { setErrors(['Enter at least one node IP address.']); return; }
    const id = crypto.randomUUID();
    request.current = id;
    setBusy(true);
    setErrors([]);
    setStatus(`Pulling ${ips.length + chosenDevices.length} node(s)...`);
    track('run', `multicfg-pull = ${ips.length + chosenDevices.length}`);
    try {
      const { results } = await desktopMultiCfg(id, {
        targets: [...ips.map(target => ({ target })), ...chosenDevices.map(deviceId => ({ deviceId }))],
        ...(ips.length ? { username: customCredentials ? username : 'diag', password: customCredentials ? password : 'ciena123' } : {}),
        withDefaults, timeoutSeconds: timeout,
      });
      const pulled: Omit<Capture, 'id'>[] = [];
      const failed: string[] = [];
      for (const result of results) {
        if (!result.ok) failed.push(`${result.target}: ${result.error}`);
        else if (!extractConfigLines(result.output).length) failed.push(`${result.target}: no config lines extracted from SSH output `
          + `(${result.output.length} characters received; try a longer timeout)`);
        else {
          pulled.push({ name: result.target, text: result.output, bytes: new TextEncoder().encode(result.output).length, targetIp: result.target, origin: 'node' });
          if (ips.includes(result.target)) rememberNode(result.target, parseNode(result.output, { source: result.target, targetIp: result.target }).hostname);
        }
      }
      const fellBack = results.flatMap(result => result.ok && result.fellBack ? [result.target] : []);
      onPulled(pulled);
      setErrors(failed);
      setStatus(`Added ${pulled.length} of ${results.length} node(s).${fellBack.length ? ` ${fellBack.join(', ')} rejected excluding-bootstrap, so the full running config was used.` : ''}`);
      if (pulled.length) notify(`Added ${pulled.length} live configuration(s).`);
    } catch (reason) {
      setStatus('');
      setErrors([reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason)]);
    } finally {
      request.current = '';
      setBusy(false);
    }
  }

  return <Panel title="Pull from live nodes" description="Desktop only. Read-only: sends set session more off and show running config excluding-bootstrap (or show running config on older releases) over SSH port 22. Nothing is changed on the nodes.">
    <div className="field-grid">
      <div className="input-field"><label className="field-label" htmlFor="multicfg-ips">Node IP addresses</label>
        <textarea id="multicfg-ips" rows={4} value={targets} disabled={busy} spellCheck={false} placeholder={'192.0.2.10\n192.0.2.11'}
          onChange={event => setTargets(event.target.value)} />
        <div className="field-hint">One per line or comma-separated. Lines starting with # are ignored.</div></div>
      <div>
        {saved.length > 0 && <div className="input-field"><label className="field-label" htmlFor="multicfg-saved">Add from Node List</label>
          <select id="multicfg-saved" value="" disabled={busy} onChange={event => {
            const address = event.target.value;
            if (address) setTargets(current => current.trim() ? `${current.trimEnd()}\n${address}` : address);
          }}>
            <option value="">Choose a saved node</option>
            {saved.map(node => <option key={node.address} value={node.address}>{nodeLabel(node)}</option>)}
          </select></div>}
        {devices.length > 0 && <fieldset className="input-field mt-4"><legend className="field-label">Inventory devices</legend>
          {devices.map(device => <label key={device.deviceId} className="check-label"><input type="checkbox" disabled={busy}
            checked={chosenDevices.includes(device.deviceId)} onChange={event => setChosenDevices(current => event.target.checked
              ? [...current, device.deviceId] : current.filter(item => item !== device.deviceId))} />{device.label}</label>)}
        </fieldset>}
      </div>
    </div>
    <label className="check-label mt-4"><input type="checkbox" checked={customCredentials} disabled={busy}
      onChange={event => { setCustomCredentials(event.target.checked); setPassword(''); }} />Use custom username and password</label>
    {!customCredentials && <p className="entry-note">Using public SAOS factory-default credentials (diag / ciena123) for IP addresses.</p>}
    {customCredentials && <div className="field-grid mt-4">
      <div className="input-field"><label className="field-label" htmlFor="multicfg-username">Device username</label>
        <input id="multicfg-username" value={username} disabled={busy} onChange={event => setUsername(event.target.value)} autoComplete="off" /></div>
      <div className="input-field"><label className="field-label" htmlFor="multicfg-password">Device password</label>
        <input id="multicfg-password" type="password" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} autoComplete="off" /></div>
    </div>}
    <div className="field-grid mt-4">
      <label className="check-label"><input type="checkbox" checked={withDefaults} disabled={busy} onChange={event => {
        setWithDefaults(event.target.checked);
        if (event.target.checked && timeout < 120) setTimeoutSeconds(120);
      }} />Include default values (show running config with-defaults)</label>
      <div className="input-field"><label className="field-label" htmlFor="multicfg-timeout">Timeout per command (seconds)</label>
        <input id="multicfg-timeout" type="number" min={5} max={600} value={timeout} disabled={busy}
          onChange={event => setTimeoutSeconds(Math.max(5, Math.min(600, Math.round(Number(event.target.value) || 15))))} /></div>
    </div>
    <div className="flex flex-wrap gap-2 mt-4">
      <button className="button primary" disabled={busy || disabled || (customCredentials && (!username || !password))} onClick={() => void pull()}>
        <Server size={14} />{busy ? 'Pulling...' : 'Pull configurations'}</button>
      {busy && <button className="button" onClick={() => void desktopMultiCfgCancel(request.current)}><X size={14} />Cancel</button>}
    </div>
    {status && <p className="entry-note mt-4" role="status">{status}</p>}
    {errors.length > 0 && <div className="issues" role="alert"><div className="issue-error"><strong>Some nodes could not be pulled</strong>
      <ul>{errors.map((message, index) => <li key={index}>{message}</li>)}</ul></div></div>}
  </Panel>;
}
