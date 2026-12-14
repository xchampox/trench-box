#!/usr/bin/env node
/**
 * Extracts all local PDFs in `references/*.pdf` into:
 *   - `references/extracted/<pdf-slug>/_full-pages.txt` (grep-only full dump)
 *   - `references/extracted/<pdf-slug>/01-...md`, `02-...md`, ... (<600-line slices)
 *   - `references/INDEX.md` (<= 180 lines compact lookup table)
 *
 * Reuses the Pass 5A PyMuPDF (`pymupdf`) extraction & reading-order helpers
 * in `scripts/build_catalog.py`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const REF_DIR = path.join(ROOT_DIR, "references");
const EXTRACTED_DIR = path.join(REF_DIR, "extracted");
const INDEX_PATH = path.join(REF_DIR, "INDEX.md");

const MAX_SLICE_LINES = 550; // Strictly < 600 lines including slice header
const HARD_SLICE_LIMIT = 599;
const MAX_INDEX_LINES = 180;

const PYTHON_EXTRACTOR = String.raw`
import json
import os
import re
import sys
from pathlib import Path
import pymupdf

root_dir = Path(sys.argv[1])
ref_dir = root_dir / "references"
sys.path.insert(0, str(root_dir / "scripts"))
import build_catalog as bc

NOISE_PREFIXES = (
    "- in 1099",
    "in 1099",
    "thus, the world",
    "and thus humanity",
    "for 800 years",
    "in the 800 years",
    "through that yawning",
    "jerusalem was the first",
    "sealed deep within",
    "blinded by greed",
    "this is hell",
    "this is the",
    "god help us",
    "beelzebub spoke",
    "ca 92626",
)

def clean_heading_text(s: str) -> str:
    s = s.replace("\u00aa", "").replace("\u2260", "").replace("\u2022", "")
    s = re.sub(r"[\.\u2026]{3,}\s*\d*\s*$", "", s)
    s = re.sub(r"\s+", " ", s).strip(" -:")
    return s

def is_decorative_or_stat(text: str) -> bool:
    t = text.strip()
    if len(t) < 3:
        return True
    low = t.lower()
    if any(low.startswith(p) for p in NOISE_PREFIXES):
        return True
    if any(
        phrase in low
        for phrase in (
            "the following",
            "following battlekit",
            "are unique to",
            "apply to a",
            "can be found",
            "only available",
            "meant to get you",
        )
    ):
        return True
    if t[0].islower():
        return True
    if "<DUCATS>" in t or "<GLORY>" in t:
        return True
    if re.fullmatch(r"[\d\W]+", t):
        return True
    if re.match(r"^[+-]?\d+\s*(DICE|INJURY|ARMOUR|MOVE)", t, re.I):
        return True
    if t.startswith('"') or t.endswith(".") or t.endswith(",") or t.endswith(";"):
        return True
    if len(t) > 60:
        return True
    return False

def merge_consecutive_headings(items):
    merged = []
    for sz, is_major, txt in items:
        if (
            merged
            and abs(merged[-1][0] - sz) <= 2.0
            and merged[-1][1] == is_major
            and len(merged[-1][2]) + len(txt) + 1 <= 72
            and not re.search(r"Cost[:\s]", txt, re.I)
            and not re.search(r"Cost[:\s]", merged[-1][2], re.I)
        ):
            prev_sz, prev_maj, prev_txt = merged[-1]
            merged[-1] = (prev_sz, prev_maj, f"{prev_txt} {txt}".strip())
        else:
            merged.append((sz, is_major, txt))
    return merged

def extract_pdf(pdf_path: Path):
    fn = pdf_path.name
    slug = pdf_path.stem
    is_rb = "rulebook" in fn.lower()
    is_red = "red-brigade" in fn.lower()
    _, rules_ver, _, title = bc.detect_pdf_classification(pdf_path)
    tag = "[v1.0.2 Supplement]" if rules_ver.startswith("1.0") else "[v1.1 Official]"

    doc = pymupdf.open(pdf_path)
    pw = float(doc[0].rect.width) if len(doc) > 0 else 595.0
    is_mobile = pw > 680.0
    is_letter = 605.0 <= pw <= 625.0

    toc_by_page = {}
    if is_rb:
        for lvl, t_title, pg in doc.get_toc():
            if lvl <= 2 and pg >= 1:
                toc_by_page.setdefault(pg, []).append((lvl, clean_heading_text(t_title)))

    pages = []
    for idx, page in enumerate(doc):
        pnum = idx + 1
        raw_lines = bc.extract_page_lines(page, is_rulebook=is_rb, is_red_brigade=is_red)
        ordered = bc.order_lines_reading_flow(raw_lines, is_rulebook=is_rb)

        text_lines = []
        raw_headings = []
        major_break = False

        if is_rb and pnum in toc_by_page:
            for lvl, t_title in toc_by_page[pnum]:
                if t_title and t_title.lower() not in ("contents", "credits & copyright"):
                    raw_headings.append((40.0 if lvl == 1 else 25.0, lvl == 1, t_title))
                    if lvl == 1 or (lvl == 2 and pnum >= 16):
                        major_break = True

        major_thresh = 48.0 if is_mobile else (32.0 if is_letter else 33.0)
        sub_thresh = 28.0 if is_mobile else (24.0 if is_letter else 23.0)
        unit_thresh = 46.0 if is_mobile else 19.0

        for l in ordered:
            t = l["text"]
            sz = float(l["size"])
            text_lines.append(t)

            if is_rb:
                continue
            if pnum <= 4 and ("credits" in t.lower() or "contents" in t.lower()):
                continue
            ct = clean_heading_text(t)
            if not ct:
                continue
            is_unit_cost = sz >= unit_thresh and (
                "Cost" in t or re.match(r"^(?:\d+\s*-\s*\d+|\d+)\s+[A-Z]", ct)
            )
            if is_unit_cost:
                unit_name = clean_heading_text(re.sub(r"\s*-?\s*Cost.*$", "", ct))
                if unit_name and not is_decorative_or_stat(unit_name):
                    raw_headings.append((sz, False, unit_name))
                continue
            if is_decorative_or_stat(ct):
                continue

            if sz >= major_thresh:
                raw_headings.append((sz, True, ct))
                if pnum >= 5:
                    major_break = True
            elif sz >= sub_thresh and not l["italic"]:
                is_sub_major = any(
                    kw in ct.lower()
                    for kw in (
                        "creating a warband",
                        "special rules",
                        "armoury tables",
                        "battlekit",
                        "elite warband entries",
                        "troops warband entries",
                        "warband entries",
                        "goetic powers",
                        "alchemical formulas",
                        "sample lists",
                        "miniatures",
                        "changelog",
                        "strains of",
                    )
                )
                raw_headings.append((sz, is_sub_major, ct))
                if pnum >= 5 and is_sub_major:
                    major_break = True

        merged = merge_consecutive_headings(raw_headings)
        deduped = []
        seen = set()
        for sz, is_maj, htxt in merged:
            key = htxt.lower()
            if key not in seen and len(htxt) >= 3:
                seen.add(key)
                deduped.append({"text": htxt, "major": is_maj, "size": round(sz, 1)})

        pages.append({
            "page": pnum,
            "lines": text_lines,
            "headings": deduped,
            "majorBreak": major_break,
        })

    return {
        "file": fn,
        "slug": slug,
        "title": title,
        "versionTag": tag,
        "pageCount": len(doc),
        "pages": pages,
    }

pdfs = sorted(ref_dir.glob("*.pdf"), key=lambda p: p.name.lower())
for pdf_path in pdfs:
    result = extract_pdf(pdf_path)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()
`;

function slugify(str) {
  return str
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38)
    .replace(/-+$/g, "");
}

function formatPageBlock(pageObj) {
  const out = [`--- [Page ${pageObj.page}] ---`];
  for (const line of pageObj.lines) {
    out.push(line);
  }
  out.push("");
  return out;
}

function buildSlicesForBook(book) {
  const slices = [];
  let curPages = [];
  let curLines = 3; // 3-line markdown header overhead
  let lastActiveHeading = "";

  const flushSlice = () => {
    if (curPages.length === 0) return;
    const startP = curPages[0].page;
    const endP = curPages[curPages.length - 1].page;

    const allHeadings = [];
    const seen = new Set();
    for (const p of curPages) {
      for (const h of p.headings) {
        const key = h.text.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          allHeadings.push(h);
        }
      }
    }

    const majorHeads = allHeadings.filter((h) => h.major).map((h) => h.text);
    const anyHeads = allHeadings.map((h) => h.text);
    const chosenHeads = (majorHeads.length > 0 ? majorHeads : anyHeads).slice(0, 4);
    const fallbackTitle = lastActiveHeading
      ? `${lastActiveHeading} (cont.)`
      : `Pages ${startP}-${endP}`;
    const sliceTitle = chosenHeads[0] || fallbackTitle;
    if (chosenHeads.length > 0) {
      lastActiveHeading = chosenHeads[chosenHeads.length - 1];
    }

    const idxNum = String(slices.length + 1).padStart(2, "0");
    const slugPart = slugify(sliceTitle) || `pages-${startP}-${endP}`;
    const filename = `${idxNum}-${slugPart}.md`;

    const bodyLines = [
      `# ${book.slug} — ${sliceTitle}`,
      `> Source: \`references/${book.file}\` | ${book.versionTag} | Pages ${startP}-${endP}`,
      "",
    ];
    for (const p of curPages) {
      bodyLines.push(...formatPageBlock(p));
    }

    if (bodyLines.length > HARD_SLICE_LIMIT) {
      throw new Error(
        `Slice ${book.slug}/${filename} exceeded ${HARD_SLICE_LIMIT} lines (${bodyLines.length})`
      );
    }

    slices.push({
      filename,
      startPage: startP,
      endPage: endP,
      lineCount: bodyLines.length,
      headings: chosenHeads.length > 0 ? chosenHeads : [fallbackTitle],
      content: bodyLines.join("\n"),
    });

    curPages = [];
    curLines = 3;
  };

  for (const pageObj of book.pages) {
    const blockLines = pageObj.lines.length + 2; // marker + lines + blank
    const wouldExceed = curPages.length > 0 && curLines + blockLines > MAX_SLICE_LINES;
    const hitPageWindow = curPages.length >= 10 && curLines >= 220;
    const hitMajorSection =
      curPages.length > 0 && pageObj.majorBreak && curLines >= 210;

    if (wouldExceed || hitPageWindow || hitMajorSection) {
      flushSlice();
    }

    // Safety: if a single page itself somehow exceeded MAX_SLICE_LINES, split lines
    if (blockLines + 3 > MAX_SLICE_LINES) {
      const chunkSize = MAX_SLICE_LINES - 10;
      for (let off = 0; off < pageObj.lines.length; off += chunkSize) {
        const subLines = pageObj.lines.slice(off, off + chunkSize);
        curPages.push({
          ...pageObj,
          lines: subLines,
        });
        flushSlice();
      }
      continue;
    }

    curPages.push(pageObj);
    curLines += blockLines;
  }

  flushSlice();
  return slices;
}

function buildFullPagesTxt(book) {
  const lines = [
    `# GREP-ONLY FULL TEXT DUMP: ${book.file} (${book.versionTag}, ${book.pageCount} pages)`,
    `# WARNING: NEVER READ THIS WHOLE FILE INTO CONTEXT — use rg / Select-String or open a <600-line slice from references/INDEX.md.`,
    "",
  ];
  for (const p of book.pages) {
    lines.push(...formatPageBlock(p));
  }
  return lines.join("\n");
}

function escapePipe(s) {
  return s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
}

function main() {
  if (!fs.existsSync(REF_DIR)) {
    throw new Error(`Missing references/ directory at ${REF_DIR}`);
  }

  const pyRes = spawnSync("python", ["-B", "-c", PYTHON_EXTRACTOR, ROOT_DIR], {
    cwd: ROOT_DIR,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
  });

  if (pyRes.error) {
    throw pyRes.error;
  }
  if (pyRes.status !== 0) {
    console.error(pyRes.stderr);
    throw new Error(`Python PDF extractor failed with exit code ${pyRes.status}`);
  }

  const books = pyRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  // Order: Rulebook first, then v1.1 Official compendiums, then v1.0.2 Supplements
  books.sort((a, b) => {
    const rank = (bk) =>
      bk.slug.includes("Rulebook") ? 0 : bk.versionTag.includes("1.0.2") ? 2 : 1;
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.slug.localeCompare(b.slug);
  });

  // Clean & regenerate references/extracted/
  fs.rmSync(EXTRACTED_DIR, { recursive: true, force: true });
  fs.mkdirSync(EXTRACTED_DIR, { recursive: true });

  const indexLines = [
    "# Local Rulebook & Compendium Index",
    "> Generated by `npm.cmd run rules:extract` (`scripts/extract-local-rules.mjs`). Open ONLY the target `<600`-line slice below, or `rg` against `references/extracted/<slug>/_full-pages.txt` (grep-only; NEVER read whole `_full-pages.txt`).",
  ];

  let totalSlices = 0;
  let maxSliceLinesSeen = 0;

  for (const book of books) {
    const bookDir = path.join(EXTRACTED_DIR, book.slug);
    fs.mkdirSync(bookDir, { recursive: true });

    fs.writeFileSync(
      path.join(bookDir, "_full-pages.txt"),
      buildFullPagesTxt(book),
      "utf8"
    );

    const slices = buildSlicesForBook(book);
    totalSlices += slices.length;

    indexLines.push(
      `## ${book.slug} ${book.versionTag} (${book.pageCount}p)`,
      "| Slice File | Page Range | Major Headings |",
      "| --- | --- | --- |"
    );

    for (const sl of slices) {
      if (sl.lineCount > maxSliceLinesSeen) {
        maxSliceLinesSeen = sl.lineCount;
      }
      fs.writeFileSync(path.join(bookDir, sl.filename), sl.content, "utf8");
      const pageRange =
        sl.startPage === sl.endPage ? `p.${sl.startPage}` : `pp.${sl.startPage}-${sl.endPage}`;
      let headsStr = sl.headings.map(escapePipe).join("; ");
      if (headsStr.length > 96) {
        headsStr = headsStr.slice(0, 93).trimEnd() + "...";
      }
      indexLines.push(`| \`extracted/${book.slug}/${sl.filename}\` | ${pageRange} | ${headsStr} |`);
    }
  }

  const indexText = indexLines.join("\n") + "\n";
  if (indexLines.length > MAX_INDEX_LINES) {
    throw new Error(
      `references/INDEX.md exceeded ${MAX_INDEX_LINES} lines (${indexLines.length} lines). Tighten slice grouping.`
    );
  }

  fs.writeFileSync(INDEX_PATH, indexText, "utf8");

  console.log(
    `[extract-local-rules] Processed ${books.length} PDFs -> ${totalSlices} slices (max slice=${maxSliceLinesSeen} lines), INDEX.md=${indexLines.length} lines.`
  );
}

main();
