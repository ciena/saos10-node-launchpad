export interface MultiCfgNode {
  label: string;
  hostname: string | null;
  displayIp: string | null;
  source: string;
  targetIp: string | null;
  configLines: string[];
  sections: Array<[string, string[]]>;
  errors: string[];
}

export const OFFLINE_EXTENSIONS: string[];
export const EXCLUDING_BOOTSTRAP_COMMAND: string;
export const FALLBACK_COMMAND: string;
export const WITH_DEFAULTS_COMMAND: string;

export function pyStrip(text: string): string;
export function pySplit(text: string): string[];
export function normalizeText(text: string): string;
export function isShowRunCommand(line: string): boolean;
export function isExcludingBootstrapCommand(line: string): boolean;
export function findLastShowRunBlock(text: string): string[] | null;
export function extractConfigLines(rawText: string): string[];
export function groupSections(lines: string[]): Array<[string, string[]]>;
export function extractHostname(lines: string[]): string | null;
export function ipVersion(text: string): 0 | 4 | 6;
export type IpCandidate = [line: string, address: string];
export interface IpCandidates { loopback: IpCandidate[]; mgmtbr0: IpCandidate[]; ipv4: IpCandidate[]; ipv6: IpCandidate[] }
export function extractCandidateIps(lines: string[]): IpCandidates;
export function selectDisplayIp(candidates: IpCandidates, targetIp?: string | null, preferIpv6?: boolean): string | null;
export function parseNode(rawText: string, options: { source: string; targetIp?: string | null; preferIpv6?: boolean }): MultiCfgNode;
export function decodeCapture(bytes: ArrayBuffer | ArrayBufferView): string;
export function alignSections(nodes: MultiCfgNode[]): { slots: string[]; maps: number[][] };
export function buildRows(nodes: MultiCfgNode[]): string[][];
export function toCsv(rows: string[][]): string;
export function aggregateCsv(nodes: MultiCfgNode[]): string;
export function defaultOutputName(count: number): string;
export function looksLikeCommandError(output: string, command?: string | null): boolean;
export function endsWithBarePrompt(text: string): boolean;
export function parseIpList(text: string): string[];
