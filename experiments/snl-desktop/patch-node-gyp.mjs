import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Remove this compatibility patch when node-gyp ships tar 8 support:
// https://github.com/nodejs/node-gyp/pull/3396
const require = createRequire(import.meta.url);
let packagePath;
try {
  packagePath = require.resolve('node-gyp/package.json');
} catch (error) {
  const omitDev = (process.env.npm_config_omit ?? '').split(/\s+/).includes('dev')
    || process.env.NODE_ENV === 'production';
  if (error.code === 'MODULE_NOT_FOUND' && omitDev && !process.argv.includes('--verify')) process.exit(0);
  throw error;
}
const { version } = JSON.parse(readFileSync(packagePath, 'utf8'));
if (version !== '12.4.0') throw new Error(`Unexpected node-gyp version ${version}; review tar 8 compatibility`);

const file = join(dirname(packagePath), 'lib/install.js');
const original = `              tar.extract({
                strip: 1,`;
const patched = `              (source) => tar.extract({
                input: source,
                strip: 1,`;
const source = readFileSync(file, 'utf8');
if (source.split(patched).length === 2 && !source.includes(original)) {
  process.exit(0);
}
if (process.argv.includes('--verify') || source.split(original).length !== 2 || source.includes(patched)) {
  throw new Error('node-gyp tar 8 compatibility patch is missing or does not match the locked version');
}
writeFileSync(file, source.replace(original, patched));
