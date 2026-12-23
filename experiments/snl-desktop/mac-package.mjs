import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('Build the macOS app on macOS so native dependencies match the target.');
if (!['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported macOS architecture');
const here = dirname(fileURLToPath(import.meta.url));
const parent = join(here, 'release');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, `snli-${process.arch}-`));
execFileSync(process.execPath, [join(here, 'build.mjs')], { cwd: here, stdio: 'inherit' });
execFileSync(process.execPath, [
  join(here, 'node_modules/electron-builder/cli.js'), '--mac', 'dir', 'dmg', `--${process.arch}`,
  '--config', join(here, 'electron-builder.yml'), `--config.directories.output=${output}`,
], { cwd: here, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const name = `Ciena-SAOS-Node-Launchpad-${version}-mac-${process.arch}.dmg`;
const image = join(output, name);
execFileSync('hdiutil', ['verify', image], { stdio: 'inherit' });
const hash = createHash('sha256');
for await (const chunk of createReadStream(image)) hash.update(chunk);
writeFileSync(`${image}.sha256`, `${hash.digest('hex')}  ${name}\n`);
copyFileSync(join(here, 'Install Instructions.txt'), join(output, 'Install Instructions.txt'));
console.log(`Unsigned desktop application output: ${output}`);
console.log(`macOS installer: ${image}`);
