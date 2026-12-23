# Ciena SAOS Node Launchpad (SNL)

## Download Ciena SAOS Node Launchpad

**[Downloads](https://github.com/ciena/saos10-node-launchpad/releases)** — open **Assets** on a release page:

- **macOS Apple silicon (arm64):** `Ciena-SAOS-Node-Launchpad-<version>-mac-arm64.dmg`
- **Windows x64:** `Ciena-SAOS-Node-Launchpad-<version>-win-x64-portable.exe`
- **Linux x64:** `Ciena-SAOS-Node-Launchpad-<version>-linux-x64.tar.gz`

Desktop builds are unsigned; macOS builds are not notarized. Download the matching `.sha256`
file as well and verify the checksum before running; the release also includes
`Ciena-SAOS-Node-Launchpad-Install-Instructions.txt`. See [Standalone App Install Instructions](#standalone-app-install-instructions)
below for first launch and platform-specific security requirements.
Project, web-component and OpenDyslexic license texts are available in Page settings;
desktop packages also include Electron/Chromium and desktop dependency licenses.

New releases are published only after the HTML, site ZIP and all three desktop
builds have been reviewed and verified. If a release is delayed, check the **Release** workflow in
[Actions](https://github.com/ciena/saos10-node-launchpad/actions).
Older releases may not have desktop assets.

A web version of the **SAOS10 CLI Tools** workbook: a quickstart guide and config generators that take a Ciena SAOS 10 node from out-of-the-box to carrying MEF Carrier Ethernet services.

It ships three ways:

- **GitHub Pages**, built from `main`, plus a preview of every PR.
- **A standalone HTML file** attached to each [GitHub Release](https://github.com/ciena/saos10-node-launchpad/releases), `saos10-node-launchpad-vX.Y.Z.html`. Most tools work without a server or network; remote translator validation requires internet access.
- **Ciena SAOS Node Launchpad desktop apps**, available as GitHub Release assets for the platforms above.

Downloads inherit their hosting location's access controls.

The repository is `ciena/saos10-node-launchpad`. The SNL abbreviation and browser-storage keys stay
unchanged so saved preferences, configurations and personal cheatsheet entries
remain available. Original workbook tab names and historical release downloads
retain their source identities; new builds use the Ciena SAOS Node Launchpad name.
The standalone HTML filename and project URLs remain unchanged. Desktop builds
retain the internal `com.ciena.snl.interactive` ID, `snl-desktop` Linux executable
and `SNL Interactive` profile directory.
Existing preferences, drafts, inventory and host-key pins do not need migration.

## Instructions for users and AI assistants

This section is also shown in the app's **Instructions** page and bundled in the
standalone HTML. When using an AI assistant with the HTML, treat these
instructions and the visible page content as the tool's operating guide:

- The Launchpad generates and reviews configuration text. It does not log in to,
  configure, save to, or otherwise control a SAOS device **when used as standalone
  HTML or a static website**. The optional native Ciena SAOS Node Launchpad desktop app
  connects to devices only for the read-only MultiCFG Agg config pulls described
  below; it does not send configuration. See `experiments/snl-desktop/README.md`.
- Review generated commands, warnings, platform/release assumptions and service
  impact before copying or applying anything. A generated command is not an
  instruction to execute it.
- **Config Validator** sends submitted SAOS10 CLI to
  `https://dgwl7tykn828q.cloudfront.net/mcp` when the user selects **Review with
  SAOS Translator** or **Preview NETCONF XML**. Validation also sends any
  optional prior configuration; the selected release and platform are included.
  Do not submit credentials or secrets. Validation is against YANG semantics;
  a pass is not proof of hardware support or a successful lab test.
  XML preview requires the translator to advertise its pivot-parity check. The
  current service does not advertise it, so preview reports unavailable until
  that capability is deployed.
- **MultiCFG Agg** lines up `show running-config` captures from several SAOS 10
  nodes side by side (one CSV column per node, grouped by feature section),
  ported from the TBForge Multi Config Aggregator with byte-identical CSV output.
  Standalone HTML only loads files or pasted text in the browser. The desktop app
  can also pull running configs read-only over SSH (port 22); it sends only
  `set session more off` and `show running config ...` commands. Desktop SSH
  requires independently verified host-key pins; see the desktop setup guide.
- Generator-local checks, translator/YANG diagnostics, published documentation
  and hardware/lab results are distinct evidence. Report which evidence exists
  and its platform/release; do not infer lab verification from a YANG pass.
- For interpreting lab results, assume tested 3984 behavior also applies to
  3931, 394x, 398x, 51xx and 81xx devices, and tested 3926/3926v2 behavior
  applies to 392x devices. These are working assumptions, not tests of each
  model. SAT Benchmark Outage remains device-specific; use its support guidance
  rather than extrapolating across either group.
- **CLI / XML output.** The EVC, IP Interface and SAT builders have a **CLI / XML**
  selector above the output. CLI is the default. XML shows the equivalent NETCONF
  `<rpc>` requests for SAOS 10 (SAOS 6/8 are CLI only). Each RPC is a separate
  request, so the XML download is a text bundle, not one XML document. Blocks
  marked as placeholders need values filled in before use. The Launchpad does not
  send XML to devices; apply it with your own NETCONF client. A device reply of OK
  is not proof of the intended state; verify it.
- **Copying.** In the Ciena SAOS Node Launchpad desktop app, select text and use right-click
  **Copy** or Ctrl/Cmd+C. This works in output, results and code blocks.
- The footer shows the build date. Copies more than 60 days old show a dismissible
  notice to ask a Ciena contact for the latest version; this check is offline and
  makes no network request.
- Most builders work offline. Remote SAOS10 Translator validation requires an
  internet connection and browser access to the translator. The current service
  does not permit the `null` origin used by an HTML file opened directly from
  disk, so online validation does not work in that case; use the hosted site or
  desktop app for validation. XML preview is currently unavailable everywhere,
  as noted above.

  The Config Validator's release and platform choices are synchronized with the
  translator repository's YANG release directories and per-release bootstrap
  platforms. The available platform list changes when a different release is
  selected.

## Standalone App Install Instructions

The desktop app is available for macOS Apple silicon (`.dmg`), Windows x64
(portable `.exe`) and Linux x64 (`.tar.gz`). The builds are unsigned; macOS is
not notarized. Your operating system may block them: follow your organization's
software policy and consult your administrator rather than bypassing it.

Download from the public release page and verify the accompanying SHA-256
checksum. Checksums obtained from the same source detect corruption but do not
independently authenticate a download. Platform-specific instructions accompany
the release; Linux's sandbox setup may require administrator approval.
MultiCFG SSH requires independently verified host-key pins. See the
[desktop setup guide](https://github.com/ciena/saos10-node-launchpad/tree/main/experiments/snl-desktop#use-the-app).

## What's in it

| Route | From workbook tab | Notes |
|---|---|---|
| `#/` | - | Simple (task-oriented) and Expert Overview designs with direct access to all tools, without a search box or number/letter badges |
| `#/login` | Initial Login | Initially collapsed sections and nested management subsections, with copyable CLI blocks and `<PLACEHOLDER>` fill-in |
| `#/golden` | Sample Golden Configs | Fill-in values, per-section checkboxes and a combined `.txt` download with `# ` section headers and commented guidance |
| `#/cheatsheet` | SAOS10 Cheatsheet | Sections grouped by topic, with search, a topic filter and a grouped sidebar. Commands are in code blocks or command/description rows, each with its own copy control, and **Copy commands** on a section copies only its commands. Plus **Add entry**: your entries are kept in this browser and can be exported or imported as JSON. |
| `#/validate` | Config Validator | Review or paste SAOS10 CLI and validate it against a release/platform pair available in the translator repository; validation is user-initiated |
| `#/multicfg` | - | MultiCFG Agg: load or paste running configs from several nodes, preview them aligned by feature section and download the CSV. The desktop app also pulls configs from live nodes (read-only SSH) |
| `#/terms` | SAOS10 Terms | SAOS Fundamentals (adapted from [ciena/saos-labs](https://github.com/ciena/saos-labs), Apache-2.0) plus the workbook glossary |
| `#/l2evc` | NID L2 EVCs | Config generator: three form layouts (split / wizard / mirror), Basic/Advanced, Packet walk, click-to-toggle Object maps and Frame Encapsulation, share link |
| `#/l3ip` | L3 IP-Ints | SAOS10 (392x and newer), SAOS8 and SAOS6 interface configs, verify/remove commands, QinQ constraints and loopback examples |
| `#/sat` | SATBenchmarkCreator | SAOS10 SAT or SAOS6/8 benchmark configs for independently selected generator and reflector, operational commands and removal |
| `#/changelog` | - | Build release notes and browser-local cheatsheet additions with UTC timestamps and the first five lines |
| `#/instructions` | README | A self-contained copy of these instructions for people and AI assistants |

Colour convention, kept from the workbook: **yellow** = basic input, **tan** = advanced/optional input.

## Appearance and Overview

CLI Cheatsheet links use the glowing lightbulb icon; the browser favicon uses the
same artwork in Ciena red. Both are bundled into the standalone HTML.

Workspace is the sole application layout, with **Learn / Configure / Validate / Explore**
in the sidebar and responsive mobile navigation. Old layout preferences are ignored.
On desktop, drag the sidebar's right edge to resize it, or focus the edge and use the
arrow keys, Home or End. The collapse button switches to an icon rail; the sidebar
scrolls independently and remembers its width and collapsed state in this browser.
The Overview picker remembers **Simple** or **Expert** in this browser.
Simple (formerly Task hub) groups work by outcome, with Initial Login, Golden Configs
and SAOS fundamentals under Bring a node online. Expert prioritizes configuration
tools in a compact directory. Saved legacy Simple and Learning desk choices load
the new Simple design. The top-right **Settings** gear opens instant appearance controls.
Initial Login and Golden Configs show hash-prefixed guidance as unbulleted,
proportional-font notes; executable commands remain monospace. Backtick-delimited
examples within guidance or hash-prefixed CLI comments render in monospace without
changing the surrounding prose. Copy and download omit those formatting markers.
Settings also offers Standard/Comfort/Large/Extra large text (100/112.5/125/150%),
Ciena/Ocean/Orchid color schemes and Default/OpenDyslexic reading fonts. Changes
apply immediately and persist locally. Command/config fonts stay fixed-width.
OpenDyslexic Regular and Bold (lossless WOFF2 re-encodes of the supplied fonts;
italics are synthesized) and the SIL Open Font License are bundled in the site
and standalone HTML; customers do not need to install the font.
The license is viewable in Settings and stored in `reference/opendyslexic-0.92/OFL.txt`.
IP and SAT creators now support **Share settings**, just like L2: the copied URL
contains the complete input configuration and loads it locally without a backend.
Share URLs only with appropriate recipients; node addresses and other input values
are visible in the encoded link.
IP interface **Encapsulation & routing >>> Role** defaults to Data; Management adds
`role management` on SAOS10 (unsupported on SAOS6/8). Older IP drafts and share
links retain their settings and default to Data. Creator outputs omit `#` comment
lines by default; Golden Config exports retain their commented section headers.
The EVC and IP builders offer **Include inline Comments** in the Command workspace.
Enable it to add brief `#` descriptions before command sections in the preview,
section copies, Copy all and downloaded text. The preference is remembered separately
for each builder in this browser; it does not change the executable commands.
The EVC packet walk includes a selectable SOAM instance when Service OAM is enabled.
Up MEP traffic crosses the forwarding domain to the opposite port; Down MEP traffic
exits through the selected local port. Both directions are shown, with animation
disabled when reduced motion is requested.
The theme defaults to the OS preference when no theme has been saved. Overview design, theme, tool drafts,
placeholder values, and personal cheatsheet entries remain in the browser; existing v0.2.0 data uses
the same storage keys. Invalid saved data is reported rather than silently replaced.

Each published development update increments the patch revision, visible in the
footer, Changelog page and `saos10-node-launchpad-vX.Y.Z.html` filename. The Changelog page
shows release notes from v0.8.14 onward, omitting `[Unreleased]` and older releases;
the official `CHANGELOG.md` and GitHub history retain the full record. The
browser-local activity log also starts fresh at v0.8.14, without deleting older
activity records or personal entries.
Saved browser preferences and entries from earlier releases migrate to the SNL
storage namespace automatically; existing data is not deleted. Add-entry activity
snapshots include the first five lines
of command text followed by its note, persist after entry deletion, and stay in
the current browser; they are not included in HTML downloads or cheatsheet JSON
exports/imports. Existing entries and imports do not create activity records.

CLI cheatsheet headings and sidebar links are numbered in document order, without
renumbering search results. Add entry shows and assigns the next number; each
personal entry has its own section. Numbers are stored in exported entry JSON;
imports receive new local numbers to avoid collisions. Deletion does not renumber
remaining entries or reuse numbers allocated by this version. Existing unnumbered
personal entries receive numbers after the built-in sections. Built-in numbers
are consistent for everyone on the same build; additions to the bundled guide in
future builds can shift them. Personal numbers and their counter are browser-local.

## Develop

For the desktop app, including the MultiCFG Agg SSH pull path, see
`experiments/snl-desktop/README.md`. The XML builders used by the CLI / XML
output live in `src/generator/` (`evc-create-draft.ts`, `soam-create-draft.ts`,
`evc-remove-config.ts`, `evc-intent.ts`, `evc-modification-shape.ts` and
`measurement-time.ts`).

```bash
npm ci
npm run dev       # Vite dev server
npm run typecheck # strict TypeScript checks for the React UI
npm test          # node --test: generator vs. the workbook's cached values, plus tooling tests
npm run build     # dist/
npm run package   # site/ (Pages tree) + release/saos10-node-launchpad-vX.Y.Z.{html,zip}
```

`npm run package` empties `site/` before staging. Do not run it where `site/`
contains user-owned data; use the isolated build steps in the handoff instead.
To check the SAT Generator/Reflector fields in a real browser, run
`npm run package`, then `CHROME_BIN=/path/to/chrome node --test tests/sat-layout.test.js`.
This checks the standalone HTML at mobile, tablet and desktop widths, across all
the Workspace layout, both themes and Basic/Advanced modes. Run
`CHROME_BIN=/path/to/chrome npm test` after packaging to also exercise navigation,
state preservation, guide placeholders, personal notes and educational visualizations.
Browser checks are skipped
when `CHROME_BIN` is unset. CI packages the HTML before running the tests and
uses the runner's `CHROME_BIN` to include these browser checks.

The UI is **React 19 + TypeScript + Tailwind CSS 4 + Vite**. `marked` and DOMPurify render
the bundled guides. The workbook-tested generator modules remain framework-independent
JavaScript. SVG renderers have isolated React lifecycle adapters, while the property editors
use the shared React form controls. Hash routing and eager
bundling keep the single-file release usable from `file://` with no runtime network dependencies.
Packaging also puts the standalone HTML inside `site/` (and its ZIP), so the header download
works in both the main site and a PR preview. The dev server reports that packaging is required
instead of sending users to an unpublished release.

### Usage tracking

The standard build includes optional tracking hooks but no tracker. These hooks
do nothing unless a separately instrumented build supplies one. Such builds
may transmit interaction data and have their own privacy requirements.

## Layout

```
content/            Markdown content (generated from the workbook, then hand-editable)
  images/           Images referenced by content
src/
  generator/        l2evc.js, l3ip.js, sat.js: workbook-based config generators (+ tests)
  ui/               React/TypeScript shell, shared controls, builders, guides and Tailwind theme
  schema/           Workbook-derived L2 field metadata and its TypeScript contract
  viz/              packetwalk, hierarchy and frame renderers
  lib/              Low-level diagram DOM helpers and the observable L2 model (+ TypeScript contract)
tests/              Real-browser SAT visibility, offline UI interaction and tracking-hook checks
reference/xlsx-export/  Every workbook tab as values/formulas CSV + cells.json (the spec the tests check)
scripts/            export_xlsx.py, xlsx_to_content.py, sync_f0.sh, stage-site.sh
bin/                package.js (single-file build), changelog.js
```

## Regenerating content from a new workbook

```bash
python3 scripts/export_xlsx.py "SAOS10 CLI Tools - <date>.xlsx" reference/xlsx-export   # needs openpyxl
python3 scripts/xlsx_to_content.py                                 # rewrite content/*.md (except cheatsheet.md)
scripts/sync_f0.sh                                                 # refresh content/terms-f0.md from saos-labs
npm test                                                           # generator still matches the workbook?
```

`xlsx_to_content.py` overwrites `content/*.md`, so review the diff and re-apply any hand edits. The CLI Cheatsheet is the exception: `content/cheatsheet.md` is organised by topic by hand, so the script leaves it alone unless you pass `--cheatsheet`, which regenerates it in workbook order and discards that structure. Add new workbook tips to the matching topic by hand instead. The `.xlsx` itself is git-ignored.

### Content conventions

- ` ```cli ` fenced blocks become copyable command blocks.
- Initial Login and Golden Configs use icon + Copy controls on section headers instead of per-command controls; Initial Login parent sections copy their nested subsection commands too, without opening or closing accordions.
- Initial Login displays command excerpts without bullets; Golden Configs group command-bearing sections into code blocks. Creator command panels retain their code blocks.
- Golden Configs use short section titles when the original heading exceeds seven words, with the complete original heading below as normal body text. Editorial summaries live in `src/ui/guide-section-titles.ts`, keyed by the original section anchor so existing links and saved section associations remain unchanged. Add a summary there when introducing a long heading.
- CLI Cheatsheet (`content/cheatsheet.md`):
  - `## Heading` is a topic group and `### Heading` is a numbered section inside it. Keep headings to seven words or fewer and put the detail in the section's first sentence. Use bold paragraph subheaders to organize content within a section. The `mtu-sizes` anchor is linked from the builders; keep that heading.
  - ` ```cli ` fences hold commands only: no `#` comment lines, shell prompts or output. Write the explanation as a sentence above the block.
  - `` - `command` - description `` list items become command rows: the command with a copy control on the left, the description on the right. The item must start with the command.
  - ` ```text ` fences are for device output and non-SAOS files. They are shown as output and left out of **Copy commands**.
  - Commands in running text or in a table copy when clicked. Do not start a paragraph with a command; put it in a row or a fence instead.
- `` - `command` - note `` list items become one-line command rows with a Copy button.
- `<NAME>` inside code becomes a fill-in field on Initial Login and Golden Configs, remembered per page. Fundamentals, CLI field notes and Changelog show literal placeholders without a fill-in panel.
- On Golden Configs, each level-two or level-three heading starts a selectable section. Selected sections download in page order; fill in their command placeholders to enable download. Prose and `text` blocks export as `# ` comments, while `cli` blocks remain commands. Review alternatives, manual steps and config-mode transitions before applying; the download does not add a mode wrapper.

## Workbook-derived generator tests

The L2 EVC generator corrects known workbook formula issues. Its behavior and the L3 and SAT generators are tested against documented inputs and cached workbook output cells.

The L3 and SAT generators are tested against cached workbook output cells. The SAT workbook's B45:B60 selectors have been repaired and C28 cleared; reflector configuration continues to use the platform-specific formulas. The SAOS10 generator selector offers a **3924/3926 Details** dialog with offload preparation instructions using X for the model-specific port, plus the traffic-interruption warning.

The SAT Generator section includes the reflector's Benchmark MAC, whose lookup command
follows the independently selected Reflector type. Helper commands, including offload
preparation commands, have icon + Copy buttons. Optional generator/reflector node IPs
appear only in Advanced test options; switching to Basic retains their payload values.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Every PR is a release, and CI enforces it.

Report questions or corrections through the public repository's issue tracker.
