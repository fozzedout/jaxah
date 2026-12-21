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
  const blocks = BLOCKS.map((block) => ({
    ...block,
    source: readFileSync(block.sourcePath, 'utf8')
  }));
  if (!existsSync(APPS_DIR)) {
    console.log('0 files updated');
    return;
  }
  const files = readdirSync(APPS_DIR).filter((name) => name.endsWith('.html')).sort();
  let updated = 0;
  for (const name of files) {
    const full = path.join(APPS_DIR, name);
    const original = readFileSync(full, 'utf8');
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
