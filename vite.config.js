import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const buildDate = new Date().toISOString().slice(0, 10);
const licenseFiles = {
  '@node-net/netconf': 'LICENSE',
  dompurify: 'LICENSE',
  'lucide-react': 'LICENSE',
  marked: 'LICENSE.md',
  react: 'LICENSE',
  'react-dom': 'LICENSE',
  scheduler: 'LICENSE',
  tailwindcss: 'LICENSE',
  zod: 'LICENSE',
};

function licenseNotices() {
  const id = '\0snl:license-notices';
  return {
    name: 'snl-license-notices',
    resolveId(source) { if (source === 'virtual:license-notices') return id; },
    load(source) {
      if (source !== id) return;
      const notices = Object.entries(licenseFiles).map(([name, file]) => {
        const dir = resolve('node_modules', name);
        const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
        const attribution = name === 'dompurify' ? '\nCopyright Cure53 and other contributors. Apache-2.0 option.\n' : '';
        return `${name} ${pkg.version}${attribution}\n${readFileSync(resolve(dir, file), 'utf8')}`;
      });
      const projectLicense = readFileSync(new URL('./LICENSE', import.meta.url), 'utf8');
      return `export default ${JSON.stringify(['Ciena SAOS Node Launchpad\n\n' + projectLicense, ...notices].join('\n\n--------------------\n\n'))};`;
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const id of Object.keys(output.modules)) {
          const match = id.replaceAll('\\', '/').match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/);
          if (match && !Object.hasOwn(licenseFiles, match[1])) {
            throw new Error(`Missing bundled dependency license notice for ${match[1]}`);
          }
        }
      }
    },
  };
}

// `base` defaults to / for local dev.
// scripts/stage-site.sh (the Pages build) sets VITE_BASE=./ so one build works at / and under pr-preview/pr-N/.
export default defineConfig({
  plugins: [licenseNotices(), react(), tailwindcss()],
  base: process.env.VITE_BASE || '/',
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_DATE__: JSON.stringify(buildDate) },
  build: {
    // Inline every image as a data: URL so the release's single-file HTML works from disk.
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: true,
    strictPort: true,
  },
});
