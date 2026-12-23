import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { inlineHtml } from '../../bin/package.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const output = join(here, 'dist');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

execFileSync(process.execPath, [join(here, 'patch-node-gyp.mjs'), '--verify'], { cwd: here, stdio: 'inherit' });

execFileSync(process.execPath, [
  join(root, 'node_modules/vite/bin/vite.js'), 'build',
  '--base=./', '--outDir', join(output, 'renderer'), '--emptyOutDir',
], { cwd: root, stdio: 'inherit' });

const indexPath = join(output, 'renderer', 'index.html');
copyFileSync(join(here, 'build', 'icon.png'), join(output, 'icon.png'));
const index = readFileSync(indexPath, 'utf8');
const assetsDir = join(output, 'renderer', 'assets');
const assets = Object.fromEntries(readdirSync(assetsDir).map(name => [name, readFileSync(join(assetsDir, name))]));
writeFileSync(join(output, 'standalone.html'), inlineHtml(index, assets));
const inlineScripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)];
if (inlineScripts.length !== 1 || !inlineScripts[0][1].includes("localStorage.getItem('snl-theme')")) {
  throw new Error('Expected exactly one theme initialization script in the renderer');
}
writeFileSync(join(output, 'renderer', 'theme.js'), inlineScripts[0][1]);
writeFileSync(indexPath, index.replace(inlineScripts[0][0], '<script src="./theme.js"></script>'));

await build({
  entryPoints: [join(here, 'main.ts')],
  outfile: join(output, 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  define: { __SNL_VERSION__: JSON.stringify(version) },
  external: ['electron'],
  packages: 'external',
});

await build({
  entryPoints: [join(here, 'preload.ts')],
  outfile: join(output, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
});
