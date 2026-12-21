// Wikipedia article text, structured blocks and inlined images through the Worker
// (rules in airis.contract.json -> worker.wiki). Pure fetch API: the Worker and
// scripts/dev.mjs both run this; mediawiki is never called from the browser.
//
// Upstream calls run in parallel: action=query (extracts + pageimages; decides
// 404/429/502) and action=parse (HTML for structured blocks with links/images).
// Successful articles are cached for 24h in the Workers Cache API when caches
// exists, plus a small in-isolate Map as a second layer; failed parse responses
// are not cached. Client responses are no-store.
//
// HTML is capped (MAX_HTML_CHARS) before tokenising and text blocks are capped
// at maxTextChars. Small thumbnails are inlined as base64 data: URIs because
// run.html's CSP only permits img-src 'self' data: blob: (not the Wikimedia
// image hosts upload.wikimedia.org / thumb.wikimedia.org).

const json = (status, body, extra) =>
  new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra || {}),
  });

const CACHE_ORIGIN = 'https://wiki-cache.airis.invalid';
const MEM_MAX = 50;
const memCache = new Map();

const MAX_HTML_CHARS = 1_500_000;
const MAX_IMAGE_BYTES = 120_000;
const MAX_IMAGES = 4;
const IMAGE_CREDIT = 'Wikimedia Commons / Wikipedia — see file page for author and licence';
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const RAW_TAGS = new Set(['script', 'style', 'noscript', 'textarea', 'template']);
const DROP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'link', 'meta', 'table', 'math', 'svg',
  'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea',
]);
const DROP_CLASSES = new Set([
  'mw-editsection', 'navbox', 'navbox-styles', 'reflist', 'refbegin', 'references',
  'mw-references-wrap', 'hatnote', 'metadata', 'ambox', 'shortdescription', 'noprint',
  'sistersitebox', 'side-box', 'toc', 'mw-empty-elt', 'infobox', 'sidebar',
  'navigation-not-searchable', 'mw-cite-backlink', 'portalbox', 'error', 'mbox-small',
  'mw-kartographer-maplink',
]);
const NAMESPACE_PREFIXES = new Set([
  'file', 'image', 'help', 'special', 'wikipedia', 'template', 'template talk',
  'category', 'portal', 'talk', 'user', 'draft', 'module', 'mediawiki', 'book', 'timedtext',
]);
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  times: '\u00d7', minus: '\u2212', deg: '\u00b0',
};

function memGet(key, now) {
  const entry = memCache.get(key);
  if (!entry) return null;
  if (entry.expires <= now) { memCache.delete(key); return null; }
  return entry.body;
}

function memSet(key, body, ttlSeconds, now) {
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, { body, expires: now + ttlSeconds * 1000 });
  while (memCache.size > MEM_MAX) memCache.delete(memCache.keys().next().value);
}

function validTitle(title) {
  if (typeof title !== 'string') return false;
  if (title.length < 1 || title.length > 200) return false;
  if (/[\/\\#<>\[\]{}|?]/.test(title) || /[\u0000-\u001f\u007f]/.test(title)) return false;
  return true;
}

function parsePath(path) {
  if (!path.startsWith('page/')) return { status: 404, error: 'not found' };
  const raw = path.slice('page/'.length);
  let title;
  try { title = decodeURIComponent(raw); } catch { return { status: 400, error: 'bad title' }; }
  if (!validTitle(title)) return { status: 400, error: 'bad title' };
  return { title };
}

function decodeEntities(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, ent) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X'
        ? parseInt(ent.slice(2), 16)
        : parseInt(ent.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return m; }
      }
      return m;
    }
    const v = ENTITIES[ent];
    return v !== undefined ? v : m;
  });
}

function tokenize(html) {
  const tokens = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      tokens.push({ type: 'text', text: decodeEntities(html.slice(i)) });
      break;
    }
    if (lt > i) tokens.push({ type: 'text', text: decodeEntities(html.slice(i, lt)) });
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    const next = html[lt + 1] || '';
    if (next === '/') {
      let j = lt + 2;
      while (j < n && /[A-Za-z0-9:-]/.test(html[j])) j++;
      const name = html.slice(lt + 2, j).toLowerCase();
      const end = html.indexOf('>', j);
      i = end === -1 ? n : end + 1;
      if (name) tokens.push({ type: 'end', name });
      continue;
    }
    if (!/[A-Za-z]/.test(next)) {
      tokens.push({ type: 'text', text: '<' });
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    while (j < n && /[A-Za-z0-9:-]/.test(html[j])) j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs = {};
    let selfClosing = false;
    while (j < n) {
      while (j < n && /\s/.test(html[j])) j++;
      if (j >= n) break;
      if (html[j] === '>') { j++; break; }
      if (html[j] === '/' && html[j + 1] === '>') { selfClosing = true; j += 2; break; }
      if (html[j] === '/') { j++; continue; }
      let k = j;
      while (k < n && !/[\s"'=<>`\/]/.test(html[k])) k++;
      if (k === j) { j++; continue; }
      const aname = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && /\s/.test(html[j])) j++;
      let aval = '';
      if (html[j] === '=') {
        j++;
        while (j < n && /\s/.test(html[j])) j++;
        if (html[j] === '"' || html[j] === "'") {
          const q = html[j];
          j++;
          const start = j;
          const end = html.indexOf(q, j);
          if (end === -1) { aval = html.slice(start); j = n; }
          else { aval = html.slice(start, end); j = end + 1; }
        } else {
          const start = j;
          while (j < n && !/[\s>]/.test(html[j])) j++;
          aval = html.slice(start, j);
        }
      }
      attrs[aname] = decodeEntities(aval);
    }
    i = j;
    tokens.push({ type: 'start', name, attrs, selfClosing });
    if (RAW_TAGS.has(name) && !selfClosing) {
      const closeRe = new RegExp('</' + name + '\\s*>', 'ig');
      closeRe.lastIndex = i;
      const m = closeRe.exec(html);
      const endIndex = m ? m.index + m[0].length : n;
      i = endIndex;
      tokens.push({ type: 'end', name });
    }
  }
  return tokens;
}

function buildTree(tokens) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  for (const tok of tokens) {
    if (tok.type === 'text') {
      stack[stack.length - 1].children.push(tok.text);
      continue;
    }
    if (tok.type === 'start') {
      const name = tok.name;
      if (name === 'li') {
        while (stack.length > 1 && stack[stack.length - 1].tag === 'li') stack.pop();
      } else if (name === 'p' || name === 'div' || name === 'ul' || name === 'ol' || name === 'table' ||
                 name === 'blockquote' || name === 'figure' || name === 'dl' || name === 'section' ||
                 /^h[1-6]$/.test(name)) {
        if (stack.length > 1 && stack[stack.length - 1].tag === 'p') stack.pop();
      } else if (name === 'dt' || name === 'dd') {
        while (stack.length > 1 && (stack[stack.length - 1].tag === 'dt' || stack[stack.length - 1].tag === 'dd')) stack.pop();
      }
      const node = { tag: name, attrs: tok.attrs || {}, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!tok.selfClosing && !VOID_TAGS.has(name)) stack.push(node);
      continue;
    }
    if (tok.type === 'end') {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === tok.name) { stack.length = k; break; }
      }
    }
  }
  return root;
}

function classList(attrs) {
  const c = attrs && attrs.class;
  if (typeof c !== 'string' || !c) return [];
  return c.split(/\s+/).filter(Boolean);
}

function isDropped(node) {
  if (!node || typeof node === 'string') return false;
  const tag = node.tag;
  if (DROP_TAGS.has(tag)) return true;
  const cls = classList(node.attrs);
  if (tag === 'sup' && cls.some((c) => c.includes('reference') || c.includes('noprint'))) return true;
  if (cls.some((c) => DROP_CLASSES.has(c))) return true;
  return false;
}

function normalizeSpace(s) {
  return String(s).replace(/[\s\u00a0]+/g, ' ');
}

function textOf(node) {
  if (typeof node === 'string') return node;
  if (!node || isDropped(node)) return '';
  if (node.tag === 'br') return ' ';
  if (node.tag === 'img') return '';
  let out = '';
  for (const child of node.children) out += textOf(child);
  return out;
}

function trimRuns(runs) {
  while (runs.length) {
    const first = runs[0];
    first.text = (first.text || '').replace(/^\s+/, '');
    if (first.text) break;
    runs.shift();
  }
  while (runs.length) {
    const last = runs[runs.length - 1];
    last.text = (last.text || '').replace(/\s+$/, '');
    if (last.text) break;
    runs.pop();
  }
  return runs;
}

function collectRuns(children, opts) {
  const runs = [];
  const appendPlain = (text) => {
    if (!text) return;
    const norm = normalizeSpace(text);
    if (!norm) return;
    if (runs.length) {
      const last = runs[runs.length - 1];
      if (last.title === undefined && last.href === undefined) {
        last.text = normalizeSpace(last.text + norm);
        if (!last.text) runs.pop();
        return;
      }
    }
    runs.push({ text: norm });
  };

  const handleAnchor = (node) => {
    const attrs = node.attrs || {};
    const hrefRaw = typeof attrs.href === 'string' ? attrs.href : null;
    const text = normalizeSpace(textOf(node)).trim();
    if (!text) return;
    if (hrefRaw === null) { appendPlain(text); return; }
    const cls = classList(attrs);
    const lowerHref = hrefRaw.toLowerCase();
    if (cls.includes('new') || lowerHref.includes('redlink=1') || lowerHref.includes('action=edit')) {
      appendPlain(text);
      return;
    }
    const h = hrefRaw.replace(/^[\u0000-\u0020\u007f]+/, '');
    if (h.startsWith('#')) { appendPlain(text); return; }

    let titlePart = null;
    if (h.startsWith('/wiki/')) titlePart = h.slice('/wiki/'.length);
    else if (/^https:\/\/en\.wikipedia\.org\/wiki\//i.test(h)) titlePart = h.replace(/^https:\/\/en\.wikipedia\.org\/wiki\//i, '');
    else if (/^\/\/en\.wikipedia\.org\/wiki\//i.test(h)) titlePart = h.replace(/^\/\/en\.wikipedia\.org\/wiki\//i, '');

    if (titlePart !== null) {
      let decoded;
      try { decoded = decodeURIComponent(titlePart); } catch { appendPlain(text); return; }
      const noFragment = decoded.split('#')[0];
      const title = noFragment.replace(/_/g, ' ');
      const colon = title.indexOf(':');
      if (colon > 0) {
        const prefix = title.slice(0, colon).trim().toLowerCase();
        if (NAMESPACE_PREFIXES.has(prefix) || prefix.endsWith('talk')) {
          appendPlain(text);
          return;
        }
      }
      if (!validTitle(title)) { appendPlain(text); return; }
      runs.push({ text, title });
      return;
    }

    if (/^https?:\/\//i.test(h)) { runs.push({ text, href: h }); return; }
    if (h.startsWith('//')) { runs.push({ text, href: 'https:' + h }); return; }
    appendPlain(text);
  };

  const walk = (node) => {
    if (typeof node === 'string') { appendPlain(node); return; }
    if (!node || isDropped(node)) return;
    const tag = node.tag;
    if (tag === 'br') { appendPlain(' '); return; }
    if (tag === 'img' || tag === 'figure') return;
    if (opts && opts.skipLists && (tag === 'ul' || tag === 'ol')) return;
    if (tag === 'div' || tag === 'span' || tag === 'section') {
      const cls = classList(node.attrs);
      if (cls.includes('thumb') || cls.includes('thumbinner')) return;
    }
    if (tag === 'a') { handleAnchor(node); return; }
    for (const child of node.children) walk(child);
  };

  for (const child of children || []) walk(child);
  return runs;
}

function normalizeUploadSrc(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('//')) s = 'https:' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  // Wikimedia serves originals from upload.wikimedia.org and (since 2026) parser and
  // pageimages thumbnails from thumb.wikimedia.org; nothing else is accepted.
  if (u.protocol !== 'https:' || (u.hostname !== 'upload.wikimedia.org' && u.hostname !== 'thumb.wikimedia.org')) return null;
  if (u.port || u.username || u.password) return null;
  for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
  u.hash = '';
  return u.href;
}

function fileNameFromSrc(src) {
  try {
    const u = new URL(src);
    const segs = u.pathname.split('/').filter(Boolean);
    let name;
    if (u.pathname.includes('/thumb/')) name = segs[segs.length - 2] || segs[segs.length - 1];
    else name = segs[segs.length - 1];
    if (!name) return '';
    try { name = decodeURIComponent(name); } catch {}
    return name.replace(/_/g, ' ');
  } catch { return ''; }
}

function filePageFor(file) {
  return 'https://en.wikipedia.org/wiki/File:' + encodeURIComponent(file.replace(/ /g, '_'));
}

function numAttr(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!/^\d+(?:\.\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function findImageNode(node) {
  if (!node || typeof node === 'string') return null;
  if (node.tag === 'img') return node;
  if (isDropped(node)) return null;
  for (const child of node.children) {
    const r = findImageNode(child);
    if (r) return r;
  }
  return null;
}

function findDescendant(node, pred) {
  if (!node || typeof node === 'string') return null;
  if (node.tag !== '#root' && pred(node)) return node;
  if (isDropped(node)) return null;
  for (const child of node.children) {
    const r = findDescendant(child, pred);
    if (r) return r;
  }
  return null;
}

function fileFromHref(root) {
  const anchor = findDescendant(root, (n) =>
    n.tag === 'a' && n.attrs && typeof n.attrs.href === 'string' && /(?:^|\/)wiki\/(?:File|Image):/i.test(n.attrs.href));
  if (!anchor) return '';
  let h = anchor.attrs.href;
  const idx = h.search(/wiki\/(?:File|Image):/i);
  let part = h.slice(idx + 'wiki/'.length).split('#')[0].split('?')[0];
  try { part = decodeURIComponent(part); } catch {}
  return part.replace(/_/g, ' ').replace(/^(?:File|Image):/i, '').trim();
}

function makeImageBlock(root, imgNode, captionNode) {
  const src = normalizeUploadSrc(imgNode.attrs && imgNode.attrs.src);
  if (!src) return null;
  const file = fileFromHref(root) || fileNameFromSrc(src);
  if (!file) return null;
  const caption = captionNode ? trimRuns(collectRuns(captionNode.children)) : [];
  const block = {
    type: 'img',
    src,
    file,
    filePage: filePageFor(file),
    caption,
    credit: IMAGE_CREDIT,
  };
  const w = numAttr(imgNode.attrs && imgNode.attrs.width);
  const h = numAttr(imgNode.attrs && imgNode.attrs.height);
  if (w !== undefined) block.width = w;
  if (h !== undefined) block.height = h;
  return block;
}

function blockTextLength(block) {
  if (block.type === 'h') return block.text.length;
  if (block.type === 'p' || block.type === 'li') {
    return block.runs.reduce((n, r) => n + (r.text ? r.text.length : 0), 0);
  }
  if (block.type === 'img') {
    return (block.caption || []).reduce((n, r) => n + (r.text ? r.text.length : 0), 0);
  }
  return 0;
}

function addBlock(ctx, block) {
  if (ctx.stopped) return;
  const len = blockTextLength(block);
  if (ctx.textLen + len > ctx.maxTextChars) {
    ctx.truncated = true;
    ctx.stopped = true;
    return;
  }
  ctx.blocks.push(block);
  ctx.textLen += len;
}

function handleLi(li, ordered, ctx) {
  const runs = trimRuns(collectRuns(li.children, { skipLists: true }));
  if (runs.length) addBlock(ctx, { type: 'li', ordered: !!ordered, runs });
  if (!ctx.stopped) walkNestedLists(li, ctx);
}

function handleList(listNode, ordered, ctx) {
  for (const child of listNode.children) {
    if (ctx.stopped) return;
    if (typeof child === 'string') continue;
    if (isDropped(child)) continue;
    if (child.tag === 'li') handleLi(child, ordered, ctx);
    else if (child.tag === 'ul') handleList(child, false, ctx);
    else if (child.tag === 'ol') handleList(child, true, ctx);
    else if (Array.isArray(child.children) && child.tag !== 'figure') handleList(child, ordered, ctx);
  }
}

function walkNestedLists(node, ctx) {
  for (const child of node.children) {
    if (ctx.stopped) return;
    if (typeof child === 'string') continue;
    if (isDropped(child)) continue;
    if (child.tag === 'figure') continue;
    if (child.tag === 'ul') handleList(child, false, ctx);
    else if (child.tag === 'ol') handleList(child, true, ctx);
    else if (Array.isArray(child.children)) walkNestedLists(child, ctx);
  }
}

function walkBlock(node, ctx) {
  if (ctx.stopped) return;
  if (typeof node === 'string') return;
  if (!node || isDropped(node)) return;
  const tag = node.tag;
  const attrs = node.attrs || {};

  if (tag === 'figure') {
    const type = typeof attrs.typeof === 'string' ? attrs.typeof : '';
    if (type.includes('mw:File')) {
      const img = findImageNode(node);
      if (img) {
        const cap = findDescendant(node, (n) => n.tag === 'figcaption');
        const block = makeImageBlock(node, img, cap);
        if (block) addBlock(ctx, block);
      }
    } else {
      for (const child of node.children) walkBlock(child, ctx);
    }
    return;
  }

  const cls = classList(attrs);
  if ((tag === 'div' || tag === 'span') && (cls.includes('thumb') || cls.includes('thumbinner'))) {
    const img = findImageNode(node);
    if (img) {
      const cap = findDescendant(node, (n) => classList(n.attrs).includes('thumbcaption'));
      const block = makeImageBlock(node, img, cap);
      if (block) addBlock(ctx, block);
    }
    return;
  }

  if (tag === 'h1') return;
  if (/^h[2-6]$/.test(tag)) {
    const text = normalizeSpace(textOf(node)).trim();
    if (text) addBlock(ctx, { type: 'h', level: Number(tag[1]), text });
    return;
  }
  if (tag === 'p') {
    const runs = trimRuns(collectRuns(node.children));
    if (runs.length) addBlock(ctx, { type: 'p', runs });
    return;
  }
  if (tag === 'dd' || tag === 'dt') {
    const runs = trimRuns(collectRuns(node.children, { skipLists: true }));
    if (runs.length) addBlock(ctx, { type: 'p', runs });
    if (!ctx.stopped) walkNestedLists(node, ctx);
    return;
  }
  if (tag === 'ul') { handleList(node, false, ctx); return; }
  if (tag === 'ol') { handleList(node, true, ctx); return; }
  if (tag === 'li') { handleLi(node, false, ctx); return; }
  if (tag === 'br' || tag === 'img') return;

  for (const child of node.children) {
    if (ctx.stopped) return;
    walkBlock(child, ctx);
  }
}

function fileKey(file) {
  return String(file || '').replace(/_/g, ' ').trim().toLowerCase();
}

function mainImageBlock(page) {
  if (!page || !page.thumbnail || typeof page.thumbnail.source !== 'string') return null;
  const src = normalizeUploadSrc(page.thumbnail.source);
  if (!src) return null;
  let file = '';
  if (typeof page.pageimage === 'string' && page.pageimage.trim()) {
    file = page.pageimage.trim();
    try { file = decodeURIComponent(file); } catch {}
    file = file.replace(/_/g, ' ').replace(/^(?:File|Image):/i, '').trim();
  }
  if (!file) file = fileNameFromSrc(src);
  if (!file) return null;
  const block = {
    type: 'img',
    src,
    file,
    filePage: filePageFor(file),
    caption: [],
    credit: IMAGE_CREDIT,
  };
  const w = numAttr(page.thumbnail.width);
  const h = numAttr(page.thumbnail.height);
  if (w !== undefined) block.width = w;
  if (h !== undefined) block.height = h;
  return block;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, slice);
  }
  if (typeof btoa === 'function') return btoa(binary);
  return Buffer.from(binary, 'binary').toString('base64');
}

async function inlineImageData(block, fetchImpl, headers) {
  try {
    const res = await fetchImpl(block.src, { method: 'GET', headers });
    if (!res || !res.ok) return;
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '')
      .split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(ct)) return;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length > MAX_IMAGE_BYTES) return;
    block.data = `data:${ct};base64,${bytesToBase64(bytes)}`;
  } catch {}
}

/**
 * Convert MediaWiki parse HTML into the reader's block list.
 * opts: { maxTextChars, maxImages, maxHtmlChars } (defaults from the contract caps).
 * Returns { blocks, truncated }; truncated is true when HTML or text caps cut content.
 */
export function htmlToBlocks(html, opts) {
  opts = opts || {};
  const maxTextChars = Number.isFinite(opts.maxTextChars) ? opts.maxTextChars : 200000;
  const maxImages = Number.isFinite(opts.maxImages) ? Math.max(0, opts.maxImages) : MAX_IMAGES;
  const maxHtmlChars = Number.isFinite(opts.maxHtmlChars) ? opts.maxHtmlChars : MAX_HTML_CHARS;
  let source = typeof html === 'string' ? html : '';
  let truncated = false;
  if (source.length > maxHtmlChars) {
    source = source.slice(0, maxHtmlChars);
    truncated = true;
  }
  const root = buildTree(tokenize(source));
  const ctx = { blocks: [], textLen: 0, maxTextChars, truncated, stopped: false };
  for (const child of root.children) {
    if (ctx.stopped) break;
    walkBlock(child, ctx);
  }
  let imgCount = 0;
  const blocks = ctx.blocks.filter((b) => {
    if (b.type !== 'img') return true;
    imgCount++;
    return imgCount <= maxImages;
  });
  return { blocks, truncated: ctx.truncated };
}

/**
 * Handle /api/wiki/*. path is the raw path after /api/wiki/ (from lib/router.js).
 * deps: { fetch, cache } injectable for tests; defaults to globalThis.fetch and
 * (typeof caches !== 'undefined' ? caches.default : null).
 *
 * Fetches query (extract + pageimages) and parse (HTML) upstream calls in parallel.
 * The query call alone decides 404/429/502. Parse HTML is converted with
 * htmlToBlocks, capped at MAX_HTML_CHARS / maxTextChars; small Wikimedia
 * (upload./thumb.wikimedia.org) thumbnails are inlined as base64 data: URIs because run.html's CSP allows only
 * img-src 'self' data: blob:. If the parse call fails, the 200 response still has
 * text but no blocks and is not cached, so the next request retries.
 */
export async function handleWiki(wiki, request, env, url, path, deps) {
  const parsed = parsePath(path);
  if (parsed.error) return json(parsed.status, { error: parsed.error });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { allow: 'GET', 'cache-control': 'no-store' } });
  }
  if (request.method !== 'GET') return json(405, { error: 'method not allowed' }, { allow: 'GET' });

  // Same rule as the other routes: absent, same-origin, or null (opaque-origin app frames).
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== 'null' && origin !== url.origin) {
    return json(403, { error: 'cross-origin requests are refused' });
  }

  const title = parsed.title;
  const cfg = wiki || {};
  const ttl = Number.isFinite(cfg.cacheSeconds) ? cfg.cacheSeconds : 86400;
  const maxChars = Number.isFinite(cfg.maxTextChars) ? cfg.maxTextChars : 200000;
  const fetchImpl = (deps && deps.fetch) || globalThis.fetch;
  const cache = deps && Object.prototype.hasOwnProperty.call(deps, 'cache')
    ? deps.cache
    : (typeof caches !== 'undefined' && caches && caches.default ? caches.default : null);
  const cacheKey = `${CACHE_ORIGIN}/page/${title}`;

  const now = Date.now();
  const memo = memGet(cacheKey, now);
  if (memo) return json(200, memo);

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.json();
        memSet(cacheKey, body, ttl, now);
        return json(200, body);
      }
    } catch {}
  }

  const base = cfg.upstream || 'https://en.wikipedia.org/w/api.php';
  const ua = cfg.userAgent || 'airis-os/1.0 (+https://jaxah.com)';
  const headers = { 'user-agent': ua, 'api-user-agent': ua };
  const encodedTitle = encodeURIComponent(title);
  const queryUrl = base +
    '?action=query&prop=extracts%7Cinfo%7Cdescription%7Cpageimages&inprop=url&explaintext=1&exsectionformat=wiki&piprop=thumbnail%7Cname&pithumbsize=400&redirects=1&format=json&formatversion=2&titles=' +
    encodedTitle;
  const parseUrl = base +
    '?action=parse&prop=text&disableeditsection=1&disabletoc=1&disablelimitreport=1&redirects=1&format=json&formatversion=2&page=' +
    encodedTitle;

  const queryPromise = (async () => fetchImpl(queryUrl, { method: 'GET', headers }))();
  const parsePromise = (async () => {
    try {
      const res = await fetchImpl(parseUrl, { method: 'GET', headers });
      if (!res || res.status !== 200) return null;
      const raw = await res.text();
      let data;
      try { data = JSON.parse(raw); } catch { return null; }
      const p = data && data.parse;
      if (!p || typeof p.text !== 'string') return null;
      return p;
    } catch { return null; }
  })();

  let upstream;
  try {
    upstream = await queryPromise;
  } catch {
    return json(502, { error: 'upstream unreachable' });
  }

  if (upstream.status === 429) {
    const retry = upstream.headers.get('retry-after');
    return json(429, { error: 'rate limited' }, { 'retry-after': retry || '60' });
  }
  if (!upstream.ok) return json(502, { error: 'upstream failed' });

  let data;
  try { data = await upstream.json(); } catch { return json(502, { error: 'upstream failed' }); }
  const page = data && data.query && Array.isArray(data.query.pages) ? data.query.pages[0] : null;
  if (!page || page.missing || page.invalid) return json(404, { error: 'no such article' });

  const articleTitle = page.title || title;
  let text = typeof page.extract === 'string' ? page.extract : '';
  let truncated = false;
  if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; }

  const parseResult = await parsePromise;
  let parseOk = false;
  let blocks = null;
  let blocksTruncated = false;
  if (parseResult) {
    const converted = htmlToBlocks(parseResult.text, { maxTextChars: maxChars, maxImages: MAX_IMAGES });
    blocks = converted.blocks;
    blocksTruncated = converted.truncated;

    const main = mainImageBlock(page);
    if (main) {
      const key = fileKey(main.file);
      const dupIndex = blocks.findIndex((b) => b.type === 'img' && fileKey(b.file) === key);
      if (dupIndex >= 0) {
        main.caption = blocks[dupIndex].caption || [];
        blocks.splice(dupIndex, 1);
      }
      blocks.unshift(main);
    }

    let imgCount = 0;
    blocks = blocks.filter((b) => {
      if (b.type !== 'img') return true;
      imgCount++;
      return imgCount <= MAX_IMAGES;
    });

    const images = blocks.filter((b) => b.type === 'img');
    await Promise.all(images.map((img) => inlineImageData(img, fetchImpl, headers)));
    parseOk = true;
  }

  const body = {
    title: articleTitle,
    url: page.fullurl || page.canonicalurl || ('https://en.wikipedia.org/wiki/' + encodeURIComponent(articleTitle.replace(/ /g, '_'))),
    description: page.description || '',
    text,
    fetched: new Date().toISOString(),
  };
  if (parseOk) {
    body.blocks = blocks;
    if (blocksTruncated) body.blocksTruncated = true;
  }
  if (truncated) body.truncated = true;

  if (parseOk) {
    memSet(cacheKey, body, ttl, Date.now());
    if (cache) {
      try {
        await cache.put(cacheKey, new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `max-age=${ttl}` },
        }));
      } catch {}
    }
  }
  return json(200, body);
}
