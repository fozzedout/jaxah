#!/usr/bin/env node
// Copy lib/sheet-engine.js verbatim into the marker block of every apps/*.html that has one.
// No dependencies.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_PATH = path.join(ROOT, 'lib', 'sheet-engine.js');
const APPS_DIR = path.join(ROOT, 'apps');

const BEGIN = '/* sheet-engine:begin (generated from lib/sheet-engine.js by scripts/sync-sheet-engine.mjs; do not edit) */';
const END = '/* sheet-engine:end */';

function inlineBlock(html, engine) {
  if (!html.includes(BEGIN)) return null;
  const replacementBody = '\n' + engine + (engine.endsWith('\n') ? '' : '\n');
  let out = '';
  let pos = 0;
  let found = false;
  while (true) {
    const beginIdx = html.indexOf(BEGIN, pos);
    if (beginIdx < 0) {
      out += html.slice(pos);
      break;
    }
    found = true;
    const afterBegin = beginIdx + BEGIN.length;
    const endIdx = html.indexOf(END, afterBegin);
    if (endIdx < 0) {
      throw new Error(`sheet-engine:end marker missing after begin marker at offset ${beginIdx}`);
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
    const endAfter = endIdx + END.length;
    // Keep the end marker itself from the original text.
    out += html.slice(endIdx, endAfter);
    pos = endAfter;
  }
  return found ? out : null;
}

function main() {
  const engine = readFileSync(ENGINE_PATH, 'utf8');
  if (!existsSync(APPS_DIR)) {
    console.log('0 files updated');
    return;
  }
  const files = readdirSync(APPS_DIR).filter((name) => name.endsWith('.html')).sort();
  let updated = 0;
  for (const name of files) {
    const full = path.join(APPS_DIR, name);
    const original = readFileSync(full, 'utf8');
    if (!original.includes(BEGIN)) continue;
    let next;
    try {
      next = inlineBlock(original, engine);
    } catch (err) {
      console.error(`apps/${name}: ${err.message}`);
      process.exitCode = 1;
      continue;
    }
    if (next === null || next === original) continue;
    writeFileSync(full, next, 'utf8');
    updated++;
    console.log(`updated apps/${name}`);
  }
  if (updated === 0 && !process.exitCode) console.log('0 files updated');
}

main();
