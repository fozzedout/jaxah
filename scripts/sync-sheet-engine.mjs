#!/usr/bin/env node
// Copy lib modules verbatim into their marker blocks in apps/*.html.
// No dependencies.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPS_DIR = path.join(ROOT, 'apps');

const BLOCKS = [
  {
    name: 'sheet-engine',
    begin: '/* sheet-engine:begin (generated from lib/sheet-engine.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* sheet-engine:end */',
    sourcePath: path.join(ROOT, 'lib', 'sheet-engine.js')
  },
  {
    name: 'scrap-folders',
    begin: '/* scrap-folders:begin (generated from lib/scrap-folders.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* scrap-folders:end */',
    sourcePath: path.join(ROOT, 'lib', 'scrap-folders.js')
  },
  {
    name: 'scrap-items',
    begin: '/* scrap-items:begin (generated from lib/scrap-items.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* scrap-items:end */',
    sourcePath: path.join(ROOT, 'lib', 'scrap-items.js')
  },
  {
    name: 'airis-drag',
    begin: '/* airis-drag:begin (generated from lib/airis-drag.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* airis-drag:end */',
    sourcePath: path.join(ROOT, 'lib', 'airis-drag.js')
  },
  {
    name: 'xlsx-read',
    begin: '/* xlsx-read:begin (generated from lib/xlsx-read.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* xlsx-read:end */',
    sourcePath: path.join(ROOT, 'lib', 'xlsx-read.js')
  },
  {
    name: 'map-geo',
    begin: '/* map-geo:begin (generated from lib/map-geo.js by scripts/sync-sheet-engine.mjs; do not edit) */',
    end: '/* map-geo:end */',
    sourcePath: path.join(ROOT, 'lib', 'map-geo.js')
  }
];

function inlineBlock(html, block, source) {
  if (!html.includes(block.begin)) return null;
  const replacementBody = '\n' + source + (source.endsWith('\n') ? '' : '\n');
  let out = '';
  let pos = 0;
  let found = false;
  while (true) {
    const beginIdx = html.indexOf(block.begin, pos);
    if (beginIdx < 0) {
      out += html.slice(pos);
      break;
    }
    found = true;
    const afterBegin = beginIdx + block.begin.length;
    const endIdx = html.indexOf(block.end, afterBegin);
    if (endIdx < 0) {
      throw new Error(`${block.name}:end marker missing after begin marker at offset ${beginIdx}`);
    }
    // Preserve indentation in front of the end marker, if it is alone on its line.
    const lineStart = html.lastIndexOf('\n', endIdx) + 1;
    const beforeEnd = html.slice(lineStart, endIdx);
    let endCut = endIdx;
    let endIndent = '';
    if (lineStart >= afterBegin && /^[ \t]*$/.test(beforeEnd)) {
      endCut = lineStart;
      endIndent = beforeEnd;
    }
    out += html.slice(pos, afterBegin) + replacementBody + endIndent;
    pos = endCut;
    const endAfter = endIdx + block.end.length;
    // Keep the end marker itself from the original text.
    out += html.slice(endIdx, endAfter);
    pos = endAfter;
  }
  return found ? out : null;
}

function main() {
  if (!existsSync(APPS_DIR)) {
    console.log('0 files updated');
    return;
  }
  const files = readdirSync(APPS_DIR).filter((name) => name.endsWith('.html')).sort();
  const originals = new Map();
  for (const name of files) originals.set(name, readFileSync(path.join(APPS_DIR, name), 'utf8'));
  const blocks = [];
  for (const block of BLOCKS) {
    if (!existsSync(block.sourcePath)) {
      const usedBy = files.filter((name) => originals.get(name).includes(block.begin));
      if (usedBy.length) {
        throw new Error(`${block.name}: missing source ${path.relative(ROOT, block.sourcePath)} (used by ${usedBy.join(', ')})`);
      }
      continue;
    }
    blocks.push({ ...block, source: readFileSync(block.sourcePath, 'utf8') });
  }
  let updated = 0;
  for (const name of files) {
    const full = path.join(APPS_DIR, name);
    const original = originals.get(name);
    if (!blocks.some((block) => original.includes(block.begin))) continue;
    let next = original;
    try {
      for (const block of blocks) {
        const synced = inlineBlock(next, block, block.source);
        if (synced !== null) next = synced;
      }
    } catch (err) {
      console.error(`apps/${name}: ${err.message}`);
      process.exitCode = 1;
      continue;
    }
    if (next === original) continue;
    writeFileSync(full, next, 'utf8');
    updated++;
    console.log(`updated apps/${name}`);
  }
  if (updated === 0 && !process.exitCode) console.log('0 files updated');
}

main();
