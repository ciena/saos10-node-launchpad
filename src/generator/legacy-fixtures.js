// Test fixtures pinned to the pre-1.5.41 builder defaults, so existing tests keep their expected output.
import { defaults as l2Defaults, generate as l2Generate } from './l2evc.js';
import { defaults as satDefaults, generate as satGenerate } from './sat.js';

/** L2 EVC defaults before 1.5.41: service test1, UNI/UNI on VLAN 101. */
export function legacyL2Defaults() {
  const d = l2Defaults();
  return { ...d, serviceName: 'test1', left: { ...d.left, vlan: '101' }, right: { ...d.right, role: 'UNI', vlan: '101' } };
}

/** SAT defaults before 1.5.41: in-service on port 6. */
export function legacySatDefaults() {
  return { ...satDefaults(), name: 'evpl-example-v1337', generatorPort: '6', reflectorPort: '6', mode: 'in-service' };
}

/**
 * Generate an L2 EVC over the legacy defaults; unspecified fields still use the engine defaults.
 * @param {Record<string, any>} [raw]
 */
export function generate(raw = {}) {
  return l2Generate({
    serviceName: 'test1', ...raw,
    left: { vlan: '101', ...raw.left },
    right: { role: 'UNI', vlan: '101', ...raw.right },
  });
}

/**
 * Generate a SAT benchmark over the legacy defaults.
 * @param {Record<string, any>} [raw]
 */
export function generateSat(raw = {}) {
  return satGenerate({ ...legacySatDefaults(), ...raw });
}
