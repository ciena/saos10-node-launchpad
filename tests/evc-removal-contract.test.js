import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvcRemovalIntent } from '../src/ui/EvcCandidate.ts';
import { generate, DEVICE_392X, DEVICE_OTHER } from '../src/generator/l2evc.js';
import { parseEvcRemoval } from '../src/generator/evc-remove-config.ts';

test('builder removal identities match the removal XML parser for both models and CFM modes', () => {
  for (const device of [DEVICE_392X, DEVICE_OTHER]) {
    for (const enabled of [false, true]) {
      const intent = buildEvcRemovalIntent(generate({ device, serviceName: 'service-1',
        cfm: { enabled, mdId: 'md3', maName: 'association-1' } }));
      assert.ok(intent);
      assert.deepEqual(parseEvcRemoval(intent), intent);
    }
  }
});
