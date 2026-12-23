#!/usr/bin/env bash
set -euo pipefail

tag="$1"
commit="$2"
artifacts="$3"
artifact_commit="${4:-$commit}"
version=$(node -p "require('./package.json').version")
if [[ "$tag" != "v$version" || "$(git rev-parse HEAD)" != "$commit" ]]; then
  echo "::error::Release tag, package version, and checked-out commit do not match" >&2
  exit 1
fi
if [[ ! "$artifact_commit" =~ ^([a-f0-9]{40}|[a-f0-9]{64})$ ]]; then
  echo "::error::Invalid reviewed artifact commit" >&2
  exit 1
fi
git fetch --no-tags origin "refs/tags/$tag:refs/tags/$tag"
if [[ "$(git rev-parse "refs/tags/$tag^{}")" != "$commit" ]]; then
  echo "::error::$tag does not point to the tested commit" >&2
  exit 1
fi
if [[ "$(gh release view "$tag" --json isDraft --jq .isDraft)" != "true" ]]; then
  echo "::error::$tag must be a draft release" >&2
  exit 1
fi

temp=$(mktemp -d)
mkdir "$temp/instructions"
cleanup() {
  for file in "$temp"/*; do
    if [[ -f "$file" ]]; then rm -f "$file"; fi
  done
  rm -f "$temp/instructions/Ciena-SAOS-Node-Launchpad-Install-Instructions.txt"
  rmdir "$temp/instructions" "$temp"
}
trap cleanup EXIT
files=()
for spec in \
  "Linux-X64:Ciena-SAOS-Node-Launchpad-$version-linux-x64.tar.gz" \
  "macOS-ARM64:Ciena-SAOS-Node-Launchpad-$version-mac-arm64.dmg" \
  "Windows-X64:Ciena-SAOS-Node-Launchpad-$version-win-x64-portable.exe"; do
  platform=${spec%%:*}
  name=${spec#*:}
  dir="$artifacts/snl-desktop-$platform-$artifact_commit"
  matches=()
  while IFS= read -r file; do matches+=("$file"); done < <(find "$dir" -type f -name "$name" -print)
  if [[ ${#matches[@]} != 1 || ! -f "${matches[0]}.sha256" ]]; then
    echo "::error::Expected exactly one $name and its checksum in $dir" >&2
    exit 1
  fi
  file=${matches[0]}
  (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256")
  files+=("$file" "$file.sha256")
done

instructions=()
while IFS= read -r file; do instructions+=("$file"); done < <(
  find "$artifacts/snl-desktop-Windows-X64-$artifact_commit" -type f -name 'Install Instructions.txt' -print
)
if [[ ${#instructions[@]} != 1 ]]; then
  echo "::error::Expected the Windows install instructions" >&2
  exit 1
fi
cp "${instructions[0]}" "$temp/instructions/Ciena-SAOS-Node-Launchpad-Install-Instructions.txt"
files+=("$temp/instructions/Ciena-SAOS-Node-Launchpad-Install-Instructions.txt")

existing=$(gh release view "$tag" --json assets --jq '.assets[].name')
upload=()
for file in "${files[@]}"; do
  name=$(basename "$file")
  if grep -Fqx -- "$name" <<< "$existing"; then
    gh release download "$tag" --pattern "$name" --dir "$temp"
    if ! cmp -s "$file" "$temp/$name"; then
      echo "::error::Existing release asset $name differs; refusing to overwrite it" >&2
      exit 1
    fi
    rm "$temp/$name"
    echo "$name already matches"
  else
    upload+=("$file")
  fi
done
for file in "${upload[@]}"; do
  gh release upload "$tag" "$file"
done
