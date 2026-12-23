#!/usr/bin/env bash
set -euo pipefail

tag="$1"
commit="$2"
reviewed_tree="$3"
manifest_sha="$4"
version=$(node -p "require('./package.json').version")
if [[ "$tag" != "v$version" || "$(git rev-parse HEAD)" != "$commit" ]]; then
  echo "::error::Release tag, version, and checked-out commit do not match" >&2
  exit 1
fi
if [[ ! "$reviewed_tree" =~ ^([a-f0-9]{40}|[a-f0-9]{64})$ || "$(git rev-parse 'HEAD^{tree}')" != "$reviewed_tree" ]]; then
  echo "::error::The checked-out source tree is not the inspected tree" >&2
  exit 1
fi
if [[ ! "$manifest_sha" =~ ^[a-f0-9]{64}$ ]]; then
  echo "::error::Provide the inspected manifest's SHA-256" >&2
  exit 1
fi
git fetch --no-tags origin "refs/tags/$tag:refs/tags/$tag"
if [[ "$(git rev-parse "refs/tags/$tag^{}")" != "$commit" ]]; then
  echo "::error::$tag does not point to the checked-out commit" >&2
  exit 1
fi
if [[ "$(gh release view "$tag" --json isDraft --jq .isDraft)" != "true" ]]; then
  echo "::error::$tag must be a draft release" >&2
  exit 1
fi

bundles=(
  "Ciena-SAOS-Node-Launchpad-$version-mac-arm64.dmg"
  "Ciena-SAOS-Node-Launchpad-$version-win-x64-portable.exe"
  "Ciena-SAOS-Node-Launchpad-$version-linux-x64.tar.gz"
)
files=("saos10-node-launchpad-$tag.html" "saos10-node-launchpad-$tag.zip")
for bundle in "${bundles[@]}"; do files+=("$bundle" "$bundle.sha256"); done
files+=("Ciena-SAOS-Node-Launchpad-Install-Instructions.txt")
assets=$(gh release view "$tag" --json assets --jq '.assets[].name')
if [[ "$(printf '%s\n' "$assets" | wc -l | tr -d ' ')" != $((${#files[@]} + 1)) ]]; then
  echo "::error::The draft has an unexpected number of assets" >&2
  exit 1
fi
for name in "${files[@]}" SHA256SUMS.txt; do
  if ! grep -Fxq -- "$name" <<< "$assets"; then
    echo "::error::Missing release asset: $name" >&2
    exit 1
  fi
done

temp=$(mktemp -d)
cleanup() {
  for file in "$temp"/*; do
    if [[ -f "$file" ]]; then rm -f "$file"; fi
  done
  rmdir "$temp"
}
trap cleanup EXIT
gh release download "$tag" --dir "$temp"
actual_manifest=$(sha256sum "$temp/SHA256SUMS.txt")
if [[ "${actual_manifest%% *}" != "$manifest_sha" ]]; then
  echo "::error::The uploaded manifest does not match the inspected manifest" >&2
  exit 1
fi
if [[ "$(wc -l < "$temp/SHA256SUMS.txt" | tr -d ' ')" != "${#files[@]}" ]]; then
  echo "::error::The manifest has an unexpected number of entries" >&2
  exit 1
fi
for name in "${files[@]}"; do
  hash=$(sha256sum "$temp/$name")
  if ! grep -Fxq -- "${hash%% *}  $name" "$temp/SHA256SUMS.txt"; then
    echo "::error::The inspected manifest does not match $name" >&2
    exit 1
  fi
done
for bundle in "${bundles[@]}"; do
  hash=$(sha256sum "$temp/$bundle")
  if [[ "$(cat "$temp/$bundle.sha256")" != "${hash%% *}  $bundle" ]]; then
    echo "::error::The checksum sidecar does not match $bundle" >&2
    exit 1
  fi
done
echo "Draft assets match the inspected source tree and manifest."
