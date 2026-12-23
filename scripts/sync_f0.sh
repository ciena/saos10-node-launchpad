#!/usr/bin/env sh
# Refresh content/terms-f0.md (and its SVGs) from the public ciena/saos-labs F0 lab (Apache-2.0).
set -eu
base=https://raw.githubusercontent.com/ciena/saos-labs/main/labs/F0-SAOS-Fundamentals
for f in interface-object-relationships.svg interface-packet-path.svg; do curl -fsSL "$base/$f" -o "content/images/$f"; done
{ printf '%s\n\n' '<!-- Source: https://github.com/ciena/saos-labs/blob/main/labs/F0-SAOS-Fundamentals/README.md (Apache-2.0, (c) Ciena). Re-sync with scripts/sync_f0.sh -->'
  curl -fsSL "$base/README.md" | sed -E 's#\]\(\./(interface-[a-z-]+\.svg)\)#](images/\1)#g'; } > content/terms-f0.md
echo "content/terms-f0.md refreshed"
