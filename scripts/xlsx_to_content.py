#!/usr/bin/env python3
"""Convert the workbook exports (reference/xlsx-export/*.cells.json) into the Markdown
pages under content/. Run once per workbook revision; after that the Markdown is the
source of truth and is edited directly (or through PRs).

    python3 scripts/xlsx_to_content.py [export-dir] [content-dir] [--cheatsheet]

content/cheatsheet.md is organised by topic by hand and is left alone unless --cheatsheet is
passed; regenerating it returns the page to workbook order and discards that structure.

Markdown conventions the site renders specially:
  * fenced ```cli blocks  -> copyable command blocks (lines starting with # are comments)
  * "- `command` — note"  -> a command row with its note and a copy button
  * <PLACEHOLDER> tokens in commands become fill-in fields on the page
"""
import json
import re
import shutil
import sys
from pathlib import Path

ARGS = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
REBUILD_CHEATSHEET = "--cheatsheet" in sys.argv[1:]
EXPORT = Path(ARGS[0] if ARGS else "reference/xlsx-export")
OUT = Path(ARGS[1] if len(ARGS) > 1 else "content")
IMG_OUT = OUT / "images"

PROSE_START = tuple('ABCDEFGHIJKLMNOPQRSTUVWXYZ-–—^…"“”(*[•')


def cells(slug):
    rows = {}
    for c in json.loads((EXPORT / f"{slug}.cells.json").read_text()):
        m = re.match(r"([A-Z]+)(\d+)$", c["cell"])
        if c["value"] in (None, ""):
            continue
        rows.setdefault(int(m.group(2)), {})[m.group(1)] = c
    return rows


def esc(text):
    """Escape prose for Markdown without breaking URLs."""
    t = str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    t = t.replace("*", "\\*").replace("`", "\\`").replace("|", "\\|")
    if re.match(r"^\s*(#|\d+\.|[-+] )", t):
        t = "\\" + t.lstrip()
    return t.strip()


def code_inline(cmd):
    tick = "``" if "`" in cmd else "`"
    pad = " " if cmd.startswith("`") or cmd.endswith("`") else ""
    return f"{tick}{pad}{cmd}{pad}{tick}"


def classify(text, bold):
    """Return (kind, command, note). kind: heading | comment | cmd | prose."""
    t = str(text).rstrip()
    s = t.strip()
    if s.startswith("#"):
        if bold:
            return "heading", s, None
        return "comment", s, None
    m = re.match(r"^([a-z][^>]*?)\s+-->\s*(.*)$", s)
    if m and not s.startswith(("http", "...", "…")):
        return "cmd", m.group(1).strip(), m.group(2).strip()
    if bold and s.startswith("<"):
        return "prose", s, None
    if s.startswith("http"):
        return "prose", s, None
    if s.startswith(PROSE_START) or re.match(r"^(\d+\)|\.\.\.|\^)", s) or s.startswith(("In ", "<logout", "<relogin")):
        return "prose", s, None
    return "cmd", t.strip(), None


class Writer:
    def __init__(self, title, intro=None):
        self.out = [f"# {title}", ""]
        if intro:
            self.out += [esc(intro), ""]
        self.code = []
        self.min_level = 2

    def flush(self):
        if self.code:
            while self.code and not self.code[-1].strip():
                self.code.pop()
            if self.code:
                self.out += ["```cli", *self.code, "```", ""]
            self.code = []

    def heading(self, text, level=None):
        self.flush()
        hashes = len(text) - len(text.lstrip("#"))
        title = text.lstrip("#").strip().rstrip(":")
        lvl = level or max(self.min_level, 2 if hashes <= 2 else 3)
        self.out += ["#" * lvl + " " + esc(title), ""]

    def cmd(self, c, note=None):
        if note:
            self.flush()
            self.out += [f"- {code_inline(c)} — {esc(note)}", ""]
        else:
            self.code.append(c)

    def comment(self, c):
        self.code.append(c)

    def prose(self, p, bold=False, note=None):
        self.flush()
        body = esc(p)
        if bold:
            body = f"**{body}**"
        if note:
            body += f" — {esc(note)}"
        if p.lstrip().startswith(("- ", "• ", "– ")):
            body = "- " + esc(re.sub(r"^\s*[-•–]\s*", "", p))
            if note:
                body += f" — {esc(note)}"
        self.out += [body, ""]

    def image(self, name, alt):
        self.flush()
        self.out += [f"![{alt}](images/{name})", ""]

    def text(self):
        self.flush()
        while self.out and not self.out[-1]:
            self.out.pop()
        txt = "\n".join(self.out) + "\n"
        return re.sub(r"\n{3,}", "\n\n", txt)


def clean_note(note):
    if note is None:
        return None
    n = re.sub(r"^\s*(-->|->|--|-|<<--)\s*", "", str(note)).strip()
    return n or None


def emit_line(w, cell, note=None):
    kind, val, n2 = classify(cell["value"], cell["bold"])
    note = clean_note(note or n2)
    if kind == "heading":
        w.heading(val)
        if note:
            w.prose(note)
    elif kind == "comment":
        w.comment(val)
        if note:
            w.code[-1] += f"   {note}" if note.startswith("#") else ""
            if not note.startswith("#"):
                w.prose(note)
    elif kind == "cmd":
        w.cmd(val, note)
    else:
        w.prose(val, cell["bold"], note)


def images_for(slug):
    meta = json.loads((EXPORT / f"{slug}.meta.json").read_text())
    found = {}
    for p in sorted(EXPORT.glob(f"{slug}.img*")):
        m = re.search(r"_([A-Z]+)(\d+)\.\w+$", p.name)
        IMG_OUT.mkdir(parents=True, exist_ok=True)
        dest = p.name.replace(f"{slug}.", f"{slug.lower()}-")
        shutil.copy(p, IMG_OUT / dest)
        found.setdefault(int(m.group(2)), []).append(dest)
    return found


def cheatsheet():
    rows = cells("SAOS10-Cheatsheet")
    imgs = images_for("SAOS10-Cheatsheet")
    w = Writer("SAOS10 Cheatsheet",
               "Troubleshooting and usability commands — starts with the easy, common commands and gets more advanced as you scroll. "
               "Use the search box to filter, click a command to copy it, or add your own entries.")
    for r in range(1, max(rows) + 1):
        for name in imgs.get(r, []):
            w.image(name, f"Cheatsheet image (row {r})")
        x = rows.get(r)
        if not x:
            continue
        a = x.get("A")
        note = x.get("B", {}).get("value") if "B" in x else None
        extras = [x[k] for k in "CDEFG" if k in x]
        if r == 275 and extras:  # small MTU table
            w.prose("MTU — Common: 9136 / 9216, Best (10.9.0+): 9700 / 9800")
            continue
        if r in (276, 277) and not a:
            continue
        if a:
            emit_line(w, a, note)
        elif note:
            w.prose(note)
        for e in extras:
            k, val, _ = classify(e["value"], e["bold"])
            (w.cmd(val) if k in ("cmd", "comment") else w.prose(val))
    return w.text()


def golden():
    rows = cells("Sample-Golden-Cfgs")
    w = Writer("Sample Golden Configs",
               "Common day-one configs (NTP, licensing, SNMP, global profiles). Edit the <PLACEHOLDER> fields, then copy each block.")
    b_block = []
    for r in range(1, max(rows) + 1):
        x = rows.get(r, {})
        a, b = x.get("A"), x.get("B")
        if r == 1:
            continue
        if b and (b["bold"] or b_block) and r >= 119:
            b_block.append(b)
            b = None
        if a:
            emit_line(w, a, b["value"] if b and not str(b["value"]).startswith(("system ", "Step")) else None)
            if b and str(b["value"]).startswith(("system ", "Step")):
                k, val, _ = classify(b["value"], False)
                w.cmd(val) if k == "cmd" else w.prose(val)
    if b_block:
        w.flush()
        w.heading("## MTU for releases before 10.9.0 (use 9216)")
        for c in b_block[1:]:
            emit_line(w, c)
    return w.text()


def initial_login():
    rows = cells("Initial-Login")
    w = Writer("Initial Login",
               "Out-of-box access, removing the factory ZTP configs and bringing up management IP. "
               "Fill in the <PLACEHOLDER> fields once and every block on the page updates.")
    titles = {"A": "Default Login and Console", "C": "Nuke the ZTP Configs (if not using ZTP)",
              "E": "[392x] Initial IP Configs for Management",
              "G": "[393x, 394x, 398x, 51xx, 81xx] Initial IP Configs for Management"}
    for col in "ACEG":
        w.min_level = 2
        w.heading(titles[col], 2)
        w.min_level = 3
        for r in range(2, max(rows) + 1):
            c = rows.get(r, {}).get(col)
            if c:
                emit_line(w, c)
    return w.text()


def start_here():
    rows = cells("START-HERE")
    lines = [str(rows[r]["A"]["value"]) for r in sorted(rows) if "A" in rows[r]]
    return lines


def terms_glossary():
    """The workbook's own Terms tab: ASCII object diagram (col A) + definitions (col B)."""
    rows = cells("SAOS10-Terms")
    cols = {}
    for r in sorted(rows):
        for k, c in rows[r].items():
            cols.setdefault(k, []).append((r, str(c["value"]), c["bold"]))
    return cols


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if REBUILD_CHEATSHEET:
        (OUT / "cheatsheet.md").write_text(cheatsheet())
    else:
        print("cheatsheet.md left unchanged (organised by topic by hand); pass --cheatsheet to regenerate it in workbook order")
    (OUT / "golden-configs.md").write_text(golden())
    (OUT / "initial-login.md").write_text(initial_login())
    (OUT / "_start-here.txt").write_text("\n".join(start_here()) + "\n")
    g = terms_glossary()
    md = ["# SAOS10 Terms (from the workbook)", ""]
    for k in sorted(g):
        vals = g[k]
        if any(v.startswith(("+", "|", "  ")) for _, v, _ in vals):
            md += ["```text", *[v for _, v, _ in vals], "```", ""]
        else:
            for _, v, b in vals:
                md += [(f"**{esc(v)}**" if b else esc(v)), ""]
    (OUT / "terms-workbook.md").write_text("\n".join(md))
    (OUT / "_terms-glossary.txt").unlink(missing_ok=True)
    for f in sorted(OUT.glob("*")):
        print(f"{f}  {f.stat().st_size if f.is_file() else ''}")


if __name__ == "__main__":
    main()
