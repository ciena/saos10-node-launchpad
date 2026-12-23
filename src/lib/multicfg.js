// MultiCFG Agg: a JavaScript port of the TBForge Multi Config Aggregator
// (TBForge_mca.py). It turns SAOS 10
// `show running-config` captures from several nodes into one row-aligned CSV
// with a column per node. The CSV must stay byte-for-byte identical to the
// Python tool's output, so string handling follows Python semantics
// (str.strip/split whitespace, Unicode \w and \b, ipaddress, difflib).

const WS = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const S = `[${WS}]`;
const NS = `[^${WS}]`;
const W = '[\\p{L}\\p{N}_]';
const NOT_W_BEFORE = `(?<!${W})`;
const NOT_W_AFTER = `(?!${W})`;

const LEADING_WS = new RegExp(`^${S}+`, 'u');
const TRAILING_WS = new RegExp(`${S}+$`, 'u');
const SPLIT_WS = new RegExp(`${S}+`, 'u');

const LOG_PREFIX = new RegExp(`^${NS}+${S}*-${S}*\\p{Nd}{1,2}:\\p{Nd}{2}:\\p{Nd}{2}(?:\\.\\p{Nd}+)?${S}*//${S}?`, 'u');
const PROMPT = new RegExp(`^${W}[\\p{L}\\p{N}_./:\\-@]*\\??[>#](?:${S}|$)`, 'u');
const BARE_PROMPT = new RegExp(`^${W}[\\p{L}\\p{N}_./:\\-@]*\\??[>#]${S}*$`, 'u');
const CONNECTION_TO = new RegExp(`^Connection to${NOT_W_AFTER}`, 'u');
const SESSION_CLOSED = /SESSION CLOSED/iu;
const TOK1 = new RegExp(`^(?:sh|show)${NS}*$`, 'iu');
const TOK2 = new RegExp(`^run${NS}*$`, 'iu');
const TOK3 = new RegExp(`^conf${NS}*$`, 'iu');
const TOK4 = new RegExp(`^(?:excl${NS}*|.*excluding-bootstrap.*)$`, 'iu');
const SHELL_PARSER_FAILURE = /^SHELL PARSER FAILURE/iu;
const PAGINATION = new RegExp(`^(?:--More--|-+${S}*more${S}*-+)$`, 'iu');
const ANSI_ESCAPE = /\x1b\[[0-9;]*[A-Za-z]/g;
const OPENS_NESTED_OBJECT = new RegExp(`^${NS}+ "[^"]*"$`, 'u');
const HOSTNAME = new RegExp(`${NOT_W_BEFORE}hostname${S}+"([^"]+)"`, 'u');
const INTERFACE_LOOPBACK = new RegExp(`interface${S}+"([^"]+)"[^\\n]*${NOT_W_BEFORE}type loopback${NOT_W_AFTER}`, 'gu');
const INTERFACE_INDEX = /"[A-Za-z_-]*?(\p{Nd}+)"/u;
const CARET_LINE = new RegExp(`^[${WS}\\-]*\\^${S}*$`, 'u');

const SECTION_ALIASES = new Map([['g8032-ring', 'g8032-rings'], ['ring-ports', 'g8032-rings'], ['ring-port', 'g8032-rings']]);
const ACCESS_PROFILES = 'access-profiles';
const COMMAND_ERROR_PREFIXES = ['shell parser failure', 'syntax error', 'unknown command', 'unrecognized command',
  'no matching entry found', 'not accepted', 'error:', '% '];

export const OFFLINE_EXTENSIONS = ['.txt', '.log', '.cfg', '.md'];
export const EXCLUDING_BOOTSTRAP_COMMAND = 'show running config excluding-bootstrap';
export const FALLBACK_COMMAND = 'show running config';
export const WITH_DEFAULTS_COMMAND = 'show running config with-defaults';

export function pyStrip(text) {
  return text.replace(LEADING_WS, '').replace(TRAILING_WS, '');
}

export function pySplit(text) {
  const stripped = pyStrip(text);
  return stripped ? stripped.split(SPLIT_WS) : [];
}

function pySplitLines(text) {
  const lines = text.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function compareCodePoints(a, b) {
  const left = [...a];
  const right = [...b];
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = left[index].codePointAt(0) - right[index].codePointAt(0);
    if (difference) return difference;
  }
  return left.length - right.length;
}

const DIGIT = /^\p{Nd}$/u;
function digitValue(char) {
  let point = char.codePointAt(0);
  let offset = 0;
  while (point > 0 && DIGIT.test(String.fromCodePoint(point - 1))) { point--; offset++; }
  return offset % 10;
}

function compareDigitStrings(a, b) {
  const normalize = text => [...text].map(digitValue).join('').replace(/^0+(?=\d)/, '');
  const left = normalize(a);
  const right = normalize(b);
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
}

export function normalizeText(text) {
  let value = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (value.startsWith('\ufeff')) value = value.slice(1);
  return value.split('\n').map(line => line.replace(LOG_PREFIX, '')).join('\n');
}

function findShowRunSpan(tokens) {
  for (let start = 0; start < tokens.length; start++) {
    if (!TOK1.test(tokens[start]) || start + 2 >= tokens.length) continue;
    if (!TOK2.test(tokens[start + 1]) || !TOK3.test(tokens[start + 2])) continue;
    let end = start + 2;
    if (end + 1 < tokens.length && TOK4.test(tokens[end + 1])) end++;
    return [start, end];
  }
  return null;
}

export function isShowRunCommand(line) {
  return findShowRunSpan(pySplit(line)) !== null;
}

export function isExcludingBootstrapCommand(line) {
  const span = findShowRunSpan(pySplit(line));
  return span !== null && span[1] > span[0] + 2;
}

function isStopMarker(line) {
  return PROMPT.test(line) || line.includes('Goodbye.') || CONNECTION_TO.test(line) || SESSION_CLOSED.test(line);
}

function commandRejected(lines, index) {
  return index + 1 < lines.length && SHELL_PARSER_FAILURE.test(pyStrip(lines[index + 1]));
}

function lastAccepted(indices, lines) {
  for (let index = indices.length - 1; index >= 0; index--) {
    if (!commandRejected(lines, indices[index])) return indices[index];
  }
  return null;
}

export function findLastShowRunBlock(text) {
  const lines = text.split('\n');
  const commands = [];
  lines.forEach((line, index) => { if (isShowRunCommand(line)) commands.push(index); });
  if (!commands.length) return null;
  const unpiped = commands.filter(index => !lines[index].includes('|'));
  let start = lastAccepted(unpiped, lines);
  if (start === null) start = lastAccepted(commands, lines);
  if (start === null) start = unpiped.length ? unpiped[unpiped.length - 1] : commands[commands.length - 1];
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (isStopMarker(line)) break;
    block.push(line);
  }
  return block;
}

export function extractConfigLines(rawText) {
  const text = normalizeText(rawText);
  const block = findLastShowRunBlock(text);
  const cleaned = [];
  for (const raw of block ?? text.split('\n')) {
    const line = pyStrip(raw.replace(ANSI_ESCAPE, ''));
    if (!line || PAGINATION.test(line) || isStopMarker(line)) continue;
    cleaned.push(line);
  }
  return cleaned;
}

export function groupSections(lines) {
  const sections = [];
  let current = null;
  let depth = 0;
  for (const line of lines) {
    if (depth > 0) {
      sections[sections.length - 1][1].push(line);
      if (line === 'exit') depth--;
      else if (OPENS_NESTED_OBJECT.test(line)) depth++;
      continue;
    }
    if (line === 'exit') {
      if (sections.length) sections[sections.length - 1][1].push(line);
      else { current = 'exit'; sections.push([current, [line]]); }
      continue;
    }
    if (line === ACCESS_PROFILES) {
      current = ACCESS_PROFILES;
      sections.push([current, [line]]);
      depth = 1;
      continue;
    }
    const first = line.split(' ', 1)[0];
    const token = SECTION_ALIASES.get(first) ?? first;
    if (token !== current) {
      current = token;
      sections.push([current, []]);
    }
    sections[sections.length - 1][1].push(line);
  }
  return sections;
}

export function extractHostname(lines) {
  for (const line of lines) {
    const match = HOSTNAME.exec(line);
    if (match) return match[1];
  }
  return null;
}

function isAsciiDigits(text) {
  return /^[0-9]+$/.test(text);
}

function parseIpv4(text) {
  if (!text || text.includes('/')) return null;
  const octets = text.split('.');
  if (octets.length !== 4) return null;
  const values = [];
  for (const octet of octets) {
    if (!octet || !isAsciiDigits(octet) || octet.length > 3 || (octet !== '0' && octet[0] === '0')) return null;
    const value = Number(octet);
    if (value > 255) return null;
    values.push(value);
  }
  return values;
}

function isIpv6(text) {
  if (text.includes('/')) return false;
  const percent = text.indexOf('%');
  let address = text;
  if (percent >= 0) {
    const scope = text.slice(percent + 1);
    if (!scope || scope.includes('%')) return false;
    address = text.slice(0, percent);
  }
  if (!address) return false;
  const parts = address.split(':');
  if (parts.length < 3) return false;
  if (parts[parts.length - 1].includes('.')) {
    const ipv4 = parseIpv4(parts.pop());
    if (!ipv4) return false;
    parts.push(((ipv4[0] << 8) | ipv4[1]).toString(16), ((ipv4[2] << 8) | ipv4[3]).toString(16));
  }
  if (parts.length > 9) return false;
  let skip = null;
  for (let index = 1; index < parts.length - 1; index++) {
    if (!parts[index]) {
      if (skip !== null) return false;
      skip = index;
    }
  }
  let high;
  let low;
  if (skip !== null) {
    high = skip;
    low = parts.length - skip - 1;
    if (!parts[0] && --high) return false;
    if (!parts[parts.length - 1] && --low) return false;
    if (8 - (high + low) < 1) return false;
  } else {
    if (parts.length !== 8 || !parts[0] || !parts[parts.length - 1]) return false;
    high = parts.length;
    low = 0;
  }
  const hextet = part => /^[0-9a-fA-F]{1,4}$/.test(part);
  for (let index = 0; index < high; index++) if (!hextet(parts[index])) return false;
  for (let index = parts.length - low; index < parts.length; index++) if (!hextet(parts[index])) return false;
  return true;
}

/** Python ipaddress.ip_address() acceptance: 4, 6 or 0 (not an address). */
export function ipVersion(text) {
  if (parseIpv4(text)) return 4;
  return isIpv6(text) ? 6 : 0;
}

function stripCommas(text) {
  return text.replace(/^,+/, '').replace(/,+$/, '');
}

function lineAddresses(line) {
  const found = [];
  for (const raw of pySplit(line.replaceAll('"', ' '))) {
    const token = stripCommas(raw);
    const version = ipVersion(token);
    if (version) found.push([token, version]);
  }
  return found;
}

function addressesForInterface(lines, name) {
  const needle = `interface "${name}"`;
  const results = [];
  for (const line of lines) {
    if (!line.includes(needle)) continue;
    for (const [address] of lineAddresses(line)) results.push([line, address]);
  }
  return results;
}

export function extractCandidateIps(lines) {
  const names = [...new Set([...lines.join('\n').matchAll(INTERFACE_LOOPBACK)].map(match => match[1]))]
    .sort(compareCodePoints);
  const ipv4 = [];
  const ipv6 = [];
  for (const line of lines) {
    for (const [address, version] of lineAddresses(line)) (version === 4 ? ipv4 : ipv6).push([line, address]);
  }
  return {
    loopback: names.flatMap(name => addressesForInterface(lines, name)),
    mgmtbr0: addressesForInterface(lines, 'mgmtbr0'),
    ipv4,
    ipv6,
  };
}

function pickDeterministic(candidates, preferIpv6) {
  if (!candidates.length) return null;
  const keyed = candidates.map(([line, address]) => {
    const match = INTERFACE_INDEX.exec(line);
    return { line, address, rank: address.includes(':') === preferIpv6 ? 0 : 1, index: match ? match[1] : null };
  });
  keyed.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.index === null || b.index === null) {
      if (a.index !== b.index) return a.index === null ? -1 : 1;
    } else {
      const difference = compareDigitStrings(a.index, b.index);
      if (difference) return difference;
    }
    return compareCodePoints(a.line, b.line);
  });
  return keyed[0].address;
}

export function selectDisplayIp(candidates, targetIp = null, preferIpv6 = false) {
  const loopback = pickDeterministic(candidates.loopback, preferIpv6);
  if (loopback) return loopback;
  const management = pickDeterministic(candidates.mgmtbr0, preferIpv6);
  if (management) return management;
  if (targetIp) return targetIp;
  if (preferIpv6 && candidates.ipv6.length) return candidates.ipv6[0][1];
  if (candidates.ipv4.length) return candidates.ipv4[0][1];
  if (candidates.ipv6.length) return candidates.ipv6[0][1];
  return null;
}

function stem(name) {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  let leading = 0;
  while (base[leading] === '.') leading++;
  return dot > leading ? base.slice(0, dot) : base;
}

/**
 * Parse one node capture. `source` is the CSV source row (file name or
 * online target IP); `targetIp` is set only for online collection.
 */
export function parseNode(rawText, { source, targetIp = null, preferIpv6 = false }) {
  const configLines = extractConfigLines(rawText);
  const hostname = extractHostname(configLines);
  const displayIp = selectDisplayIp(extractCandidateIps(configLines), targetIp, preferIpv6);
  const label = targetIp && hostname ? `${targetIp} (${hostname})` : hostname || targetIp || stem(source);
  return {
    label,
    hostname,
    displayIp,
    source,
    targetIp,
    configLines,
    sections: groupSections(configLines),
    errors: configLines.length ? [] : [`No config lines could be extracted from ${source}`],
  };
}

/** Decode file bytes like Python open(..., encoding="utf-8", errors="replace"). */
export function decodeCapture(bytes) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}

class SequenceMatcher {
  constructor(a, b) {
    this.a = a;
    this.b = b;
    this.b2j = new Map();
    b.forEach((item, index) => {
      const list = this.b2j.get(item);
      if (list) list.push(index);
      else this.b2j.set(item, [index]);
    });
  }

  findLongestMatch(alo, ahi, blo, bhi) {
    const { a, b } = this;
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map();
      for (const j of this.b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }

  matchingBlocks() {
    const queue = [[0, this.a.length, 0, this.b.length]];
    const blocks = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const match = this.findLongestMatch(alo, ahi, blo, bhi);
      const [i, j, k] = match;
      if (k) {
        blocks.push(match);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    const merged = [];
    let [i1, j1, k1] = [0, 0, 0];
    for (const [i2, j2, k2] of blocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
      else {
        if (k1) merged.push([i1, j1, k1]);
        [i1, j1, k1] = [i2, j2, k2];
      }
    }
    if (k1) merged.push([i1, j1, k1]);
    merged.push([this.a.length, this.b.length, 0]);
    return merged;
  }
}

export function alignSections(nodes) {
  let slots = [];
  let maps = [];
  for (const node of nodes) {
    const names = node.sections.map(([name]) => name);
    if (!slots.length) {
      slots = [...names];
      maps.push(names.map((_name, index) => index));
      continue;
    }
    const limit = Math.min(slots.length, names.length);
    let prefix = 0;
    while (prefix < limit && slots[prefix] === names[prefix]) prefix++;
    let suffix = 0;
    while (suffix < limit - prefix && slots[slots.length - 1 - suffix] === names[names.length - 1 - suffix]) suffix++;
    const middleA = slots.slice(prefix, slots.length - suffix);
    const middleB = names.slice(prefix, names.length - suffix);
    const blocks = [[0, 0, prefix]];
    for (const [a, b, size] of new SequenceMatcher(middleA, middleB).matchingBlocks()) {
      if (size) blocks.push([a + prefix, b + prefix, size]);
    }
    blocks.push([slots.length - suffix, names.length - suffix, suffix]);
    const nextSlots = [];
    const oldToNew = new Array(slots.length).fill(0);
    const nodeMap = new Array(names.length).fill(0);
    let i = 0;
    let j = 0;
    for (const [a, b, size] of blocks) {
      for (let k = i; k < a; k++) { oldToNew[k] = nextSlots.length; nextSlots.push(slots[k]); }
      for (let k = j; k < b; k++) { nodeMap[k] = nextSlots.length; nextSlots.push(names[k]); }
      for (let t = 0; t < size; t++) {
        oldToNew[a + t] = nextSlots.length;
        nodeMap[b + t] = nextSlots.length;
        nextSlots.push(slots[a + t]);
      }
      i = a + size;
      j = b + size;
    }
    maps = maps.map(map => map.map(index => oldToNew[index]));
    maps.push(nodeMap);
    slots = nextSlots;
  }
  return { slots, maps };
}

/** Rows (arrays of cells) of the aggregated table, as written to the CSV. */
export function buildRows(nodes) {
  const { slots, maps } = alignSections(nodes);
  const perSlot = slots.map(() => nodes.map(() => null));
  nodes.forEach((node, n) => node.sections.forEach(([, lines], k) => { perSlot[maps[n][k]][n] = lines; }));
  const rows = [
    nodes.map(node => node.hostname || ''),
    nodes.map(node => node.displayIp || ''),
    nodes.map(node => node.source || ''),
    nodes.map(() => ''),
  ];
  slots.forEach((section, index) => {
    const cells = perSlot[index];
    rows.push(cells.map(cell => cell !== null ? `# --- ${section} ---` : ''));
    const height = Math.max(0, ...cells.map(cell => cell?.length ?? 0));
    for (let row = 0; row < height; row++) rows.push(cells.map(cell => cell?.[row] ?? ''));
  });
  return rows;
}

function csvField(field, single) {
  if (single && field === '') return '""';
  return /[,"\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

/** Python csv.writer (excel dialect) text for the rows. */
export function toCsv(rows) {
  return rows.map(row => row.map(field => csvField(field, row.length === 1)).join(',') + '\r\n').join('');
}

export function aggregateCsv(nodes) {
  return toCsv(buildRows(nodes));
}

export function defaultOutputName(count) {
  return `MultiConfigAgg-${count}nodes.csv`;
}

/** Python TBForge_mca._looks_like_command_error. */
export function looksLikeCommandError(output, command) {
  const lines = pySplitLines(output);
  let start = 0;
  if (command) {
    const index = lines.findIndex(line => pyStrip(line).endsWith(command));
    if (index >= 0) start = index + 1;
  }
  for (const line of lines.slice(start)) {
    const stripped = pyStrip(line);
    if (!stripped || CARET_LINE.test(stripped)) continue;
    if (BARE_PROMPT.test(stripped)) return false;
    const lower = stripped.toLowerCase();
    return COMMAND_ERROR_PREFIXES.some(prefix => lower.startsWith(prefix));
  }
  return false;
}

/** Python TBForge_mca._ends_with_bare_prompt. */
export function endsWithBarePrompt(text) {
  const lines = pySplitLines(text);
  for (let index = lines.length - 1; index >= 0; index--) {
    const stripped = pyStrip(lines[index]);
    if (stripped) return BARE_PROMPT.test(stripped);
  }
  return false;
}

/** Parse an IP list like the Python --ip-file / --ips options. */
export function parseIpList(text) {
  return text.split(/[\n,]/).map(pyStrip).filter(line => line && !line.startsWith('#'));
}
