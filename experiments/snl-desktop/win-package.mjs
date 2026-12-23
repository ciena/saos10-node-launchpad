import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('Build the Windows app on Windows so native dependencies match the target.');
if (process.arch !== 'x64') throw new Error('Unsupported Windows architecture; only x64 is built');
const here = dirname(fileURLToPath(import.meta.url));
const parent = join(here, 'release');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, 'snli-win-x64-'));
execFileSync(process.execPath, [join(here, 'build.mjs')], { cwd: here, stdio: 'inherit' });
// Unsigned build: never pick up a signing certificate from the environment.
const env = { ...process.env };
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD']) delete env[name];
execFileSync(process.execPath, [
  join(here, 'node_modules/electron-builder/cli.js'), '--win', 'dir', 'portable', '--x64',
  '--config', join(here, 'electron-builder.yml'), `--config.directories.output=${output}`,
], { cwd: here, stdio: 'inherit', env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const productName = 'Ciena SAOS Node Launchpad';
const executable = join(output, 'win-unpacked', `${productName}.exe`);
const name = `Ciena-SAOS-Node-Launchpad-${version}-win-x64-portable.exe`;
const portable = join(output, name);
for (const file of [executable, portable]) {
  if (!statSync(file).isFile()) throw new Error(`Missing Windows build output: ${file}`);
}
const hash = createHash('sha256');
for await (const chunk of createReadStream(portable)) hash.update(chunk);
writeFileSync(`${portable}.sha256`, `${hash.digest('hex')}  ${name}\n`);
copyFileSync(join(here, 'Install Instructions.txt'), join(output, 'Install Instructions.txt'));
console.log(`Unsigned desktop application output: ${output}`);
console.log(`Windows executable: ${executable}`);
console.log(`Windows portable executable: ${portable}`);
