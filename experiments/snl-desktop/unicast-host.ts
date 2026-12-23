import { isIP } from 'node:net';
import { z } from 'zod';

export const unicastHostSchema = z.string().max(45).refine(host => {
  const family = isIP(host);
  if (family === 4) {
    const first = Number(host.split('.')[0]);
    return first !== 0 && first < 224;
  }
  if (family === 6 && !host.includes('%')) {
    const canonical = new URL(`http://[${host}]/`).hostname.slice(1, -1);
    return canonical !== '::' && !canonical.startsWith('ff');
  }
  return false;
}, 'Host must be a unicast IP address');
