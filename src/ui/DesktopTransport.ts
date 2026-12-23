type DesktopBridge = {
  version: () => Promise<string>;
  saveStandalone: () => Promise<{ saved: boolean }>;
  openProject: () => Promise<void>;
  openWebsite: (url: string) => Promise<void>;
  devices: () => Promise<unknown>;
  multicfg: (id: string, input: unknown) => Promise<unknown>;
  multicfgCancel: (id: string) => Promise<void>;
};

declare global {
  interface Window { snliDesktop?: DesktopBridge }
}

export function desktopAvailable() {
  return location.protocol === 'snl:' && location.hostname === 'app' && !!window.snliDesktop;
}

export type MultiCfgPullResult =
  | { target: string; ok: true; command: string; fellBack: boolean; output: string }
  | { target: string; ok: false; error: string };

export async function desktopMultiCfg(id: string, input: unknown) {
  if (!desktopAvailable() || !window.snliDesktop) throw new Error('Desktop service unavailable');
  return await window.snliDesktop.multicfg(id, input) as { results: MultiCfgPullResult[] };
}

export function desktopMultiCfgCancel(id: string) {
  if (!desktopAvailable() || !window.snliDesktop) return Promise.resolve();
  return window.snliDesktop.multicfgCancel(id);
}
