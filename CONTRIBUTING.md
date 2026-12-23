# Contributing

Contributions should improve the public, customer-facing Launchpad without introducing internal-only information.

## Before opening a pull request

- Use a branch and open a PR against `main`; do not commit directly to `main`.
- Add a concise, public-safe entry to `CHANGELOG.md`, align the root and desktop
  package versions and lockfiles, and leave `[Unreleased]` empty when cutting a release.
- For a public mirror, use the exact version of the approved source release; never
  increment the public version independently.
- Keep the top dated release version aligned with `package.json`. CI checks the changelog and release version.
- Run `npm run changelog:check`, `npm run changelog:release-check`, `npm run typecheck`, `npm test`, and `npm run package`.
- Review the complete diff, including screenshots, workbook exports, desktop bundles
  and generated files. Do not add credentials, customer/device data, private
  addresses, internal URLs, lab reports, unreviewed workbook data, or unapproved
  third-party content.
- Keep the two approved shell-command examples only in their designated CLI Cheatsheet sections; use generic placeholders for all example values.

## Releases and Pages

Pages and PR previews require `PAGES_DEPLOY_ENABLED=true`; previews also require
the repository Actions variable `PAGES_BASE_URL`. Set these variables only after
the Pages site and its visibility are approved. Config Validator sends submitted
configuration to the translator endpoint documented in the README when a user
requests validation or XML preview.

The Release workflow creates an **empty draft** for the version on `main`; it
does not rebuild or publish unreviewed artifacts. Build and inspect the HTML,
site ZIP, all three desktop packages, their `.sha256` files, install instructions,
licenses and contents before uploading anything. Run the native desktop CI on a
private candidate first. Verify that the private build commit's Git tree matches
the public `main` commit's `git rev-parse 'HEAD^{tree}'` exactly; a different
commit ID is expected. Review any public PR before opening it, since PR content
is immediately visible. Public PRs run desktop checks but do not upload binaries.

After the public version lands, verify the draft tag points to `main`. Download
the inspected private CI artifacts into directories named
`snl-desktop-<platform>-<private-build-commit>` as produced by CI. Then
`bash bin/publish-desktop-release.sh v<version> <public-commit> <artifacts-dir> <private-build-commit>`
attaches the verified desktop bundles and instructions to the draft. It refuses
conflicting assets rather than replacing them. Separately upload the **inspected**
HTML and site ZIP, never a later rebuild.

In a clean local directory, place exactly those nine inspected files: HTML, ZIP,
three desktop bundles, each bundle's `.sha256` sidecar, and
`Ciena-SAOS-Node-Launchpad-Install-Instructions.txt`. Run `shasum -a 256` over
all nine filenames to create `SHA256SUMS.txt`; inspect the manifest, record its
SHA-256, and upload it to the draft without overwriting existing assets. Run the
Release workflow on `main` with `publish_reviewed=true`, the inspected tree ID
and manifest SHA-256. It downloads the entire draft, rejects extras and verifies
the tag, tree, manifest, every file and each sidecar before publication. The
manifest hash must come from the locally inspected files, not from the draft.

Pages deploys the matching `main` commit only after the published release and
its required desktop assets are available. A failed verification leaves the draft
unpublished; investigate any differing asset rather than overwriting it.

Do not publish until Ciena has confirmed the repository owner, visibility, content rights, branding, and project license.
