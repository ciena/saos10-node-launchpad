import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux') throw new Error('Build the Linux app on Linux so native dependencies match the target.');
if (!['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported Linux architecture');
const here = dirname(fileURLToPath(import.meta.url));
const parent = join(here, 'release');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, `snli-linux-${process.arch}-`));
execFileSync(process.execPath, [join(here, 'build.mjs')], { cwd: here, stdio: 'inherit' });
execFileSync(process.execPath, [
  join(here, 'node_modules/electron-builder/cli.js'), '--linux', 'dir', `--${process.arch}`,
  '--config', join(here, 'electron-builder.yml'), `--config.directories.output=${output}`,
], { cwd: here, stdio: 'inherit' });
const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const name = `Ciena-SAOS-Node-Launchpad-${version}-linux-${process.arch}.tar.gz`;
const archive = join(output, name);
copyFileSync(join(here, 'Install Instructions.txt'), join(output, 'Install Instructions.txt'));
execFileSync('tar', ['-czf', archive, '-C', output, 'linux-unpacked', 'Install Instructions.txt'], { stdio: 'inherit' });
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
writeFileSync(`${archive}.sha256`, `${hash.digest('hex')}  ${name}\n`);
console.log(`Linux executable: ${join(output, 'linux-unpacked', 'snl-desktop')}`);
console.log(`Linux bundle: ${archive}`);
