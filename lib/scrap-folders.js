(function (root) {
  'use strict';

  var STOPWORDS = {};
  ('about above after again against along also although always among another around because been before being below between both cannot could does doing done down during each either else ever every example from further have having here herself himself however http https into itself just last like made make many might more most much must near need neither never new next once only other ours ourselves over perhaps quite rather really same since some still such than that their theirs them themselves then there these they this those through thus under until upon very well were what when where whether which while whom whose will with within without would your yours yourself yourselves').split(' ').forEach(function (w) { STOPWORDS[w] = true; });

  var SOURCES = { ai: true, local: true, keyword: true };

  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function collapseWs(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function cleanFolderName(name) {
    var s = collapseWs(name);
    if (s.length > 40) s = s.slice(0, 40).trim();
    return s;
  }

  function cleanQuery(query) {
    var s = collapseWs(query);
    if (s.length > 200) s = s.slice(0, 200).trim();
    return s;
  }

  function cleanSource(source) {
    return (typeof source === 'string' && has(SOURCES, source)) ? source : 'ai';
  }

  function cleanVerdicts(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v = raw[k];
      if (v === 'yes' || v === 'no') out[k] = v;
    }
    return out;
  }

  function cloneFolder(folder) {
    if (!folder || typeof folder !== 'object') return folder;
    var copy = {};
    var keys = Object.keys(folder);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === 'verdicts' && folder.verdicts && typeof folder.verdicts === 'object' && !Array.isArray(folder.verdicts)) {
        var v = {};
        var vk = Object.keys(folder.verdicts);
        for (var j = 0; j < vk.length; j++) v[vk[j]] = folder.verdicts[vk[j]];
        copy.verdicts = v;
      } else if (k === 'ids' && Array.isArray(folder.ids)) {
        copy.ids = folder.ids.slice();
      } else {
        copy[k] = folder[k];
      }
    }
    return copy;
  }

  /* ── tokens and grouping ────────────────────────────────────────────── */

  function folderName(token, members) {
    var plural = token + 's', usesPlural = false;
    var list = Array.isArray(members) ? members : [];
    for (var i = 0; i < list.length; i++) {
      var x = list[i] || {};
      var hay = ' ' + String((x.label || '') + ' ' + (x.text || '')).toLowerCase().replace(/[^a-z]+/g, ' ') + ' ';
      if (hay.indexOf(' ' + plural + ' ') !== -1) { usesPlural = true; break; }
    }
    var p = usesPlural ? plural : token;
    return p.charAt(0).toUpperCase() + p.slice(1);
  }

  function groupTokens(clip) {
    if (!clip || (clip.kind !== 'text' && clip.kind !== 'link')) return [];
    var parts = [String(clip.label || ''), String(clip.text || '')];
    if (clip.kind === 'link') {
      try { parts.push(new URL(String(clip.text || '').trim()).hostname); } catch (err) {}
    }
    var seen = {}, out = [];
    String(parts.join(' ')).toLowerCase().replace(/[^a-z]+/g, ' ').split(' ').forEach(function (w) {
      if (w.length < 4 || STOPWORDS[w]) return;
      var t = w.replace(/s$/, '');
      if (!t || STOPWORDS[t] || seen[t]) return;
      seen[t] = true; out.push(t);
    });
    return out;
  }

  function keywordGroups(clips) {
    var list = Array.isArray(clips) ? clips : [];
    var eligible = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e && (e.kind === 'text' || e.kind === 'link')) {
        eligible.push({ entry: e, tokens: groupTokens(e), open: true });
      }
    }
    var groups = [];
    while (true) {
      var counts = {};
      for (var a = 0; a < eligible.length; a++) {
        var x = eligible[a];
        if (!x.open) continue;
        for (var t = 0; t < x.tokens.length; t++) {
          var tok = x.tokens[t];
          counts[tok] = (counts[tok] || 0) + 1;
        }
      }
      var best = null, bestN = 0;
      var keys = Object.keys(counts);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var n = counts[key];
        if (n < 2) continue;
        if (n > bestN || (n === bestN && (best === null || key < best))) { best = key; bestN = n; }
      }
      if (best === null) break;
      var members = [];
      for (var m = 0; m < eligible.length; m++) {
        if (eligible[m].open && eligible[m].tokens.indexOf(best) !== -1) members.push(eligible[m].entry);
      }
      var name = folderName(best, members);
      var ids = [];
      for (var j = 0; j < eligible.length; j++) {
        var y = eligible[j];
        if (!y.open || y.tokens.indexOf(best) === -1) continue;
        y.open = false;
        ids.push(y.entry.id);
      }
      if (!ids.length) break;
      groups.push({ name: name, token: best, ids: ids });
    }
    return groups;
  }

  function localMatch(query, clip) {
    var words = String(query == null ? '' : query).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    var e = clip || {};
    var hay = (String(e.label || '') + '\n' + String(e.text || '')).toLowerCase();
    for (var i = 0; i < words.length; i++) {
      if (hay.indexOf(words[i]) === -1) return false;
    }
    return true;
  }

  function isYes(reply) {
    return /^\s*yes\b/i.test(String(reply || ''));
  }

  /* ── smart folders ──────────────────────────────────────────────────── */

  function makeId(now) {
    var n = (typeof now === 'number' && isFinite(now)) ? now : 0;
    var chars = '0123456789abcdefghijklmnopqrstuvwxyz';
    var rand = '';
    for (var i = 0; i < 5; i++) rand += chars.charAt(Math.floor(Math.random() * 36) % 36);
    return 'sf' + n.toString(36) + rand;
  }

  function recomputeIds(folder, clips) {
    if (!folder || typeof folder !== 'object') return [];
    var verdicts = folder.verdicts && typeof folder.verdicts === 'object' ? folder.verdicts : {};
    var list = Array.isArray(clips) ? clips : [];
    var ids = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || c.id == null) continue;
      var key = String(c.id);
      if (has(verdicts, key) && verdicts[key] === 'yes') ids.push(c.id);
    }
    folder.ids = ids;
    return ids;
  }

  function makeSmartFolder(spec, clips, now) {
    var s = spec && typeof spec === 'object' ? spec : {};
    var query = cleanQuery(s.query);
    var name = cleanFolderName(s.name);
    if (!name) name = cleanFolderName(query);
    if (!name) name = 'Folder';
    var created = (typeof now === 'number' && isFinite(now)) ? now : 0;
    var folder = {
      id: makeId(created),
      name: name,
      query: query,
      source: cleanSource(s.source),
      verdicts: cleanVerdicts(s.verdicts),
      ids: [],
      created: created
    };
    recomputeIds(folder, clips);
    return folder;
  }

  function normalizeSmart(raw, clips) {
    if (!Array.isArray(raw)) return [];
    var out = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      if (typeof r.id !== 'string' || !r.id.trim()) continue;
      if (has(seen, r.id)) continue;
      seen[r.id] = true;
      var query = cleanQuery(r.query);
      var name = cleanFolderName(r.name);
      if (!name) name = cleanFolderName(query);
      if (!name) name = 'Folder';
      var folder = {
        id: r.id,
        name: name,
        query: query,
        source: cleanSource(r.source),
        verdicts: cleanVerdicts(r.verdicts),
        ids: [],
        created: (typeof r.created === 'number' && isFinite(r.created)) ? r.created : 0
      };
      recomputeIds(folder, clips);
      out.push(folder);
    }
    return out;
  }

  function unchecked(folder, clips) {
    var list = Array.isArray(clips) ? clips : [];
    var verdicts = folder && folder.verdicts && typeof folder.verdicts === 'object' ? folder.verdicts : {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c) continue;
      var key = c.id;
      var v = has(verdicts, key) ? verdicts[key] : null;
      if (v !== 'yes' && v !== 'no') out.push(c);
    }
    return out;
  }

  function setVerdict(folder, clipId, yes) {
    if (!folder || typeof folder !== 'object') return folder;
    if (!folder.verdicts || typeof folder.verdicts !== 'object' || Array.isArray(folder.verdicts)) folder.verdicts = {};
    folder.verdicts[clipId] = yes ? 'yes' : 'no';
    return folder;
  }

  function localVerdict(folder, clip) {
    if (!folder) return null;
    if (folder.source === 'keyword') return groupTokens(clip).indexOf(folder.query) !== -1;
    if (folder.source === 'local') return localMatch(folder.query, clip);
    return null;
  }

  function fillLocal(folders, clips) {
    if (!Array.isArray(folders)) return folders;
    var list = Array.isArray(clips) ? clips : [];
    for (var i = 0; i < folders.length; i++) {
      var f = folders[i];
      if (!f || typeof f !== 'object') continue;
      if (f.source === 'keyword' || f.source === 'local') {
        if (!f.verdicts || typeof f.verdicts !== 'object' || Array.isArray(f.verdicts)) f.verdicts = {};
        var pending = unchecked(f, list);
        for (var j = 0; j < pending.length; j++) {
          var c = pending[j];
          var v = localVerdict(f, c);
          if (v === null) continue;
          setVerdict(f, c.id, v);
        }
      }
      recomputeIds(f, list);
    }
    return folders;
  }

  function pruneClip(folders, clipId) {
    if (!Array.isArray(folders)) return folders;
    for (var i = 0; i < folders.length; i++) {
      var f = folders[i];
      if (!f || typeof f !== 'object') continue;
      if (f.verdicts && typeof f.verdicts === 'object') delete f.verdicts[clipId];
      if (Array.isArray(f.ids)) {
        f.ids = f.ids.filter(function (id) { return id !== clipId; });
      }
    }
    return folders;
  }

  function renameSmart(folders, id, name) {
    var list = Array.isArray(folders) ? folders : [];
    var cleaned = cleanFolderName(name);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (f && f.id === id && cleaned) {
        var copy = cloneFolder(f);
        copy.name = cleaned;
        out.push(copy);
      } else {
        out.push(f);
      }
    }
    return out;
  }

  function deleteSmart(folders, id) {
    var list = Array.isArray(folders) ? folders : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) continue;
      out.push(list[i]);
    }
    return out;
  }

  function folderKey(name) {
    return cleanFolderName(name).toLowerCase().replace(/s$/, '');
  }

  function sourceFamily(source) {
    return cleanSource(source) === 'keyword' ? 'keyword' : 'saved';
  }

  function findMatch(folders, folder) {
    if (!Array.isArray(folders) || !folder || typeof folder !== 'object') return -1;
    var key = folderKey(folder.name);
    if (!key) return -1;
    var family = sourceFamily(folder.source);
    for (var i = 0; i < folders.length; i++) {
      var f = folders[i];
      if (!f || typeof f !== 'object') continue;
      if (folderKey(f.name) !== key) continue;
      if (sourceFamily(f.source) !== family) continue;
      return i;
    }
    return -1;
  }

  function mergeSmart(existing, incoming, clips) {
    var base = Array.isArray(existing) ? existing : [];
    var add = Array.isArray(incoming) ? incoming : [];
    var out = [];
    for (var i = 0; i < base.length; i++) {
      out.push(cloneFolder(base[i]));
    }
    for (var j = 0; j < add.length; j++) {
      var inc = add[j];
      if (!inc || typeof inc !== 'object' || Array.isArray(inc)) continue;
      var matchIndex = findMatch(out, inc);
      if (matchIndex !== -1) {
        var target = out[matchIndex];
        target.query = cleanQuery(inc.query);
        target.source = cleanSource(inc.source);
        var existingVerdicts = target.verdicts && typeof target.verdicts === 'object' && !Array.isArray(target.verdicts) ? target.verdicts : {};
        var incVerdicts = cleanVerdicts(inc.verdicts);
        var merged = {};
        var ek = Object.keys(existingVerdicts);
        for (var a = 0; a < ek.length; a++) {
          var ev = existingVerdicts[ek[a]];
          if (ev === 'yes' || ev === 'no') merged[ek[a]] = ev;
        }
        var ik = Object.keys(incVerdicts);
        for (var b = 0; b < ik.length; b++) merged[ik[b]] = incVerdicts[ik[b]];
        target.verdicts = merged;
      } else {
        var copy = cloneFolder(inc);
        var q = cleanQuery(copy.query);
        var nm = cleanFolderName(copy.name);
        if (!nm) nm = cleanFolderName(q);
        if (!nm) nm = 'Folder';
        copy.name = nm;
        copy.query = q;
        copy.source = cleanSource(copy.source);
        copy.verdicts = cleanVerdicts(copy.verdicts);
        out.push(copy);
      }
    }
    for (var m = 0; m < out.length; m++) {
      var folder = out[m];
      if (!folder || typeof folder !== 'object') continue;
      if (!folder.verdicts || typeof folder.verdicts !== 'object' || Array.isArray(folder.verdicts)) folder.verdicts = {};
      if (!Array.isArray(folder.ids)) folder.ids = [];
      recomputeIds(folder, clips);
    }
    return out;
  }

  function foldersFromAssignments(topics, assignments, clips, min, now) {
    var list = Array.isArray(clips) ? clips : [];
    var assign = assignments && typeof assignments === 'object' ? assignments : {};
    var topicList = Array.isArray(topics) ? topics : [];
    var threshold = (typeof min === 'number' && isFinite(min)) ? min : 2;
    var out = [];
    for (var i = 0; i < topicList.length; i++) {
      var topic = topicList[i];
      if (typeof topic !== 'string' || !cleanQuery(topic)) continue;
      var count = 0;
      for (var c = 0; c < list.length; c++) {
        var clip = list[c];
        if (clip && clip.id != null && assign[clip.id] === topic) count++;
      }
      if (count < threshold) continue;
      var verdicts = {};
      for (var k = 0; k < list.length; k++) {
        var cl = list[k];
        if (!cl || cl.id == null) continue;
        verdicts[cl.id] = assign[cl.id] === topic ? 'yes' : 'no';
      }
      out.push(makeSmartFolder({ name: topic, query: topic, source: 'ai', verdicts: verdicts }, list, now));
    }
    return out;
  }

  function foldersFromKeywordGroups(groups, clips, now) {
    var list = Array.isArray(clips) ? clips : [];
    var groupList = Array.isArray(groups) ? groups : [];
    var out = [];
    for (var i = 0; i < groupList.length; i++) {
      var g = groupList[i];
      if (!g || typeof g !== 'object') continue;
      var ids = Array.isArray(g.ids) ? g.ids : [];
      var yes = {};
      for (var j = 0; j < ids.length; j++) yes[ids[j]] = true;
      var verdicts = {};
      for (var c = 0; c < list.length; c++) {
        var clip = list[c];
        if (!clip || clip.id == null) continue;
        verdicts[clip.id] = has(yes, clip.id) ? 'yes' : 'no';
      }
      out.push(makeSmartFolder({
        name: g.name,
        query: g.token,
        source: 'keyword',
        verdicts: verdicts
      }, list, now));
    }
    return out;
  }

  /* ── human folders ──────────────────────────────────────────────────── */

  function humanFolderNames(clips) {
    var list = Array.isArray(clips) ? clips : [];
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || typeof c.folder !== 'string') continue;
      var name = c.folder;
      if (!name.trim()) continue;
      if (has(seen, name)) continue;
      seen[name] = true;
      out.push(name);
    }
    out.sort();
    return out;
  }

  function assignHumanFolder(clip, name) {
    if (!clip || typeof clip !== 'object') return clip;
    var cleaned = cleanFolderName(name);
    if (cleaned) clip.folder = cleaned;
    else delete clip.folder;
    return clip;
  }

  /* ── clip context ───────────────────────────────────────────────────── */

  function tailWords(s, n) {
    if (!s || n <= 0) return '';
    if (s.length <= n) return s;
    var start = s.length - n;
    var part = s.slice(start);
    if (part.charAt(0) !== ' ' && s.charAt(start - 1) !== ' ') {
      var sp = part.indexOf(' ');
      if (sp !== -1) part = part.slice(sp + 1);
    }
    return part.trim();
  }

  function headWords(s, n) {
    if (!s || n <= 0) return '';
    if (s.length <= n) return s;
    var part = s.slice(0, n);
    if (part.charAt(part.length - 1) !== ' ' && s.charAt(n) !== ' ') {
      var sp = part.lastIndexOf(' ');
      if (sp > 0) part = part.slice(0, sp);
    }
    return part.trim();
  }

  function contextPassage(before, after, max) {
    var limit = (typeof max === 'number' && isFinite(max)) ? Math.floor(max) : 240;
    if (limit <= 0) return '';
    var rawBefore = String(before == null ? '' : before);
    var rawAfter = String(after == null ? '' : after);
    var sepSpace = /\s$/.test(rawBefore) || /^\s/.test(rawAfter);
    var b = collapseWs(rawBefore);
    var a = collapseWs(rawAfter);
    if (!b && !a) return '';
    if (!b) return headWords(a, limit).trim();
    if (!a) return tailWords(b, limit).trim();
    var sepLen = sepSpace ? 1 : 0;
    var avail = limit - sepLen;
    if (avail < 0) avail = 0;
    var bBudget = Math.floor(avail / 2);
    var aBudget = avail - bBudget;
    var bTake = Math.min(b.length, bBudget);
    var aTake = Math.min(a.length, aBudget);
    if (bTake < bBudget) aTake = Math.min(a.length, aBudget + (bBudget - bTake));
    if (aTake < aBudget) bTake = Math.min(b.length, bBudget + (aBudget - aTake));
    var bPart = bTake > 0 ? tailWords(b, bTake) : '';
    var aPart = aTake > 0 ? headWords(a, aTake) : '';
    var sep = (sepSpace && bPart && aPart) ? ' ' : '';
    return (bPart + sep + aPart).trim();
  }

  function makeContext(heading, before, after) {
    var h = collapseWs(heading);
    if (h.length > 120) h = h.slice(0, 120).trim();
    var passage = contextPassage(before, after, 240);
    if (!h && !passage) return null;
    return { heading: h, passage: passage };
  }

  var ScrapFolders = {
    STOPWORDS: STOPWORDS,
    groupTokens: groupTokens,
    folderName: folderName,
    keywordGroups: keywordGroups,
    localMatch: localMatch,
    isYes: isYes,
    makeId: makeId,
    makeSmartFolder: makeSmartFolder,
    recomputeIds: recomputeIds,
    normalizeSmart: normalizeSmart,
    unchecked: unchecked,
    setVerdict: setVerdict,
    localVerdict: localVerdict,
    fillLocal: fillLocal,
    pruneClip: pruneClip,
    renameSmart: renameSmart,
    deleteSmart: deleteSmart,
    findMatch: findMatch,
    mergeSmart: mergeSmart,
    foldersFromAssignments: foldersFromAssignments,
    foldersFromKeywordGroups: foldersFromKeywordGroups,
    humanFolderNames: humanFolderNames,
    cleanFolderName: cleanFolderName,
    assignHumanFolder: assignHumanFolder,
    contextPassage: contextPassage,
    makeContext: makeContext
  };
  root.ScrapFolders = ScrapFolders;
})(typeof globalThis !== 'undefined' ? globalThis : this);
