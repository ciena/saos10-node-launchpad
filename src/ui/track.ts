// Optional usage hooks for an external tracker. The tracker is only
// present when a release is instrumented for upload to Highspot; otherwise every call is a no-op.
// Report fixed choices only (option values, checkbox state), never typed text.
type HsTrack = (name: string, data: { label?: string; section?: string }) => void;

export function track(name: string, label: string) {
  try { (window as unknown as { hsTrack?: HsTrack }).hsTrack?.(name, { label }); } catch { /* never break the app */ }
}

export const trackSlug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
