import { useEffect, useState } from 'react';
import { isRecord, notify, readStored, writeStored } from './state';

type SavedNode = { address: string; hostname?: string };
const key = 'read-node-list';
const changed = 'snl-node-list-changed';

/** A unicast IPv4 or IPv6 node address without a zone index. */
export function isNodeAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 45 || value.trim() !== value || !value || value.includes('%')) return false;
  if (!value.includes(':')) {
    const parts = value.split('.');
    return parts.length === 4 && parts.every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)
      && Number(parts[0]) > 0 && Number(parts[0]) < 224;
  }
  try {
    const address = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    return address !== '::' && !address.startsWith('ff');
  } catch {
    return false;
  }
}
const canonical = (address: string) => address.includes(':') ? new URL(`http://[${address}]/`).hostname : address;

function isSavedNodes(value: unknown): value is SavedNode[] {
  return Array.isArray(value) && value.length <= 1000 && value.every(node =>
    isRecord(node) && Object.keys(node).every(key => key === 'address' || key === 'hostname') &&
    isNodeAddress(node.address) &&
    (node.hostname === undefined || (typeof node.hostname === 'string' && node.hostname.trim() === node.hostname &&
      node.hostname.length > 0 && node.hostname.length <= 1024)));
}
export const nodeLabel = (node: SavedNode) => node.hostname ? `${node.hostname} (${node.address})` : node.address;
const load = () => readStored<SavedNode[]>(key, [], isSavedNodes);

export function rememberNode(address: string, reportedHostname?: string | null) {
  if (!isNodeAddress(address)) return;
  const nodes = load();
  const same = (node: SavedNode) => canonical(node.address) === canonical(address);
  const hostname = reportedHostname?.trim();
  const previous = nodes.find(same);
  const name = hostname && hostname.length <= 1024 ? hostname : previous?.hostname;
  const next = [...nodes.filter(node => !same(node)), { address, ...(name ? { hostname: name } : {}) }]
    .sort((a, b) => nodeLabel(a).localeCompare(nodeLabel(b), undefined, { sensitivity: 'base' }));
  if (next.length > 1000) { notify('Node List is full; this node was not saved.'); return; }
  writeStored(key, next);
  window.dispatchEvent(new Event(changed));
}

export function useNodeList() {
  const [nodes, setNodes] = useState(load);
  useEffect(() => {
    const refresh = () => setNodes(load());
    window.addEventListener(changed, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(changed, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return nodes;
}
