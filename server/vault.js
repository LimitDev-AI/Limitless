/* The galaxy as a folder of Markdown files: one file per topic, notes inside it.
   Works with an Obsidian vault. Files are never rewritten except to add or change
   something Limitless was asked to change, everything else in a file is kept as is.
   Deleted topics are moved to _deleted, never erased. */
import fs from 'node:fs';
import path from 'node:path';

const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega'];
export const sysName = (k) => (k < GREEK.length ? GREEK[k] : GREEK[k % GREEK.length] + ' ' + (Math.floor(k / GREEK.length) + 1));
export const slug = (s) => { const x = String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); return x || ('t' + Date.now().toString(36)); };
const NOTE_RE = /^<!-- note (\S+) (\S+) (\S+) -->[ \t]*$/;
const OTHER_COLS = new Set(['chat', 'meta']);
const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,120}$/.test(s);
const newId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
const MAX_FILES = 5000, MAX_BYTES = 2_000_000, MAX_DEPTH = 8;
const SKIP_DIR = new Set(['node_modules', '_deleted']);
const OWN_KEYS = ['id', 'created', 'group', 'summary'];

/* Split a file into frontmatter lines, a preamble kept verbatim, and our notes. Nothing is dropped. */
function parseFile(text, rel, stat) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  let body = text.replace(/\r\n/g, '\n');
  let fmLines = null; const fm = {};
  const m = body.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (m) {
    body = body.slice(m[0].length); fmLines = m[1].split('\n');
    fmLines.forEach((ln) => {
      const k = ln.match(/^([A-Za-z_]+):\s*(.*)$/); if (!k) return;
      let v = k[2].trim(); if (v.startsWith('"')) { try { v = JSON.parse(v); } catch (e) { /* keep raw */ } }
      fm[k[1]] = v;
    });
  }
  const base = path.posix.basename(rel).replace(/\.md$/i, '');
  const dirPart = path.posix.dirname(rel);
  const id = okId(fm.id) ? fm.id : slug(dirPart === '.' ? base : dirPart + '-' + base);
  const created = fm.created && !isNaN(Date.parse(fm.created)) ? new Date(fm.created).toISOString() : new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  const topic = { id, name: base, hue: 205, summary: typeof fm.summary === 'string' ? fm.summary : '', group: typeof fm.group === 'string' ? fm.group : '', createdAt: created };
  const lines = body.split('\n'); const pre = []; const notes = []; let cur = null;
  for (const ln of lines) {
    const nm = ln.match(NOTE_RE);
    if (nm) { if (cur) notes.push(cur); cur = { id: nm[1], topicId: id, createdAt: nm[2], by: nm[3], lines: [] }; }
    else if (cur) cur.lines.push(ln); else pre.push(ln);
  }
  if (cur) notes.push(cur);
  const preText = pre.join('\n');
  const shown = preText.replace(/^\s*# .*\n?/, '').trim();
  const out = notes.map((n) => ({ id: n.id, topicId: id, text: n.lines.join('\n').trim(), createdAt: n.createdAt, by: n.by })).filter((n) => n.text);
  if (shown) out.unshift({ id: id + '-legacy', topicId: id, text: shown, createdAt: created, by: 'user', readonly: true });
  return { topic, notes: out, fmLines, pre: preText, nl, hasPre: preText.trim().length > 0 };
}
const fmValue = (k, v) => (k === 'group' || k === 'summary' ? JSON.stringify(String(v || '')) : String(v));
function serialize(e) {
  const t = e.topic, vals = { id: t.id, created: t.createdAt, group: t.group || '', summary: t.summary || '' };
  let fm = e.fmLines ? e.fmLines.slice() : [];
  OWN_KEYS.forEach((k) => {
    const i = fm.findIndex((ln) => ln.startsWith(k + ':'));
    if (i >= 0) { if (e.touched && e.touched.has(k)) fm[i] = k + ': ' + fmValue(k, vals[k]); }
    else if (k === 'id' || k === 'created' || e.created || (e.touched && e.touched.has(k))) fm.push(k + ': ' + fmValue(k, vals[k]));
  });
  const out = [];
  if (fm.length) out.push('---', ...fm, '---');
  const pre = e.hasPre ? e.pre : '# ' + t.name + '\n';
  out.push(...(e.hasPre ? [pre] : ['', pre]));
  e.notes.filter((n) => !n.readonly).forEach((n) => { out.push('<!-- note ' + n.id + ' ' + n.createdAt + ' ' + (n.by || 'user').replace(/\s+/g, '') + ' -->', n.text.replace(/^<!-- note /gm, '<!-​- note '), ''); });
  let s = out.join('\n'); if (!s.endsWith('\n')) s += '\n';
  return e.nl === '\r\n' ? s.replace(/\n/g, '\r\n') : s;
}
const safeName = (name) => name.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
function atomicWrite(full, text) {
  const tmp = full + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp';
  try { fs.writeFileSync(tmp, text, 'utf8'); fs.renameSync(tmp, full); } catch (e) { try { fs.unlinkSync(tmp); } catch (x) { /* none */ } throw e; }
}

export class Vault {
  constructor(dir) { this.dir = dir; this.files = new Map(); this.cols = {}; this.colStat = {}; this.groups = {}; this.version = 0; this.truncated = false; fs.mkdirSync(path.join(dir, '.galaxy'), { recursive: true }); try { this.groups = JSON.parse(fs.readFileSync(path.join(dir, '.galaxy', 'groups.json'), 'utf8')) || {}; } catch (e) { this.groups = {}; } this.refresh(); }
  walk(dir, rel, depth, out) {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const d of ents) {
      if (out.length >= MAX_FILES) { this.truncated = true; return; }
      if (d.name.startsWith('.') || d.name.startsWith('_')) continue;
      const r = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) { if (depth < MAX_DEPTH && !SKIP_DIR.has(d.name)) this.walk(path.join(dir, d.name), r, depth + 1, out); }
      else if (d.isFile() && /\.md$/i.test(d.name)) out.push(r);
    }
  }
  loadRel(rel) { const full = path.join(this.dir, rel); const st = fs.statSync(full); if (st.size > MAX_BYTES) return null; const p = parseFile(fs.readFileSync(full, 'utf8'), rel, st); return { mtime: st.mtimeMs, size: st.size, ...p }; }
  refresh() {
    let changed = false; const seen = new Set(); const list = []; this.truncated = false; this.walk(this.dir, '', 0, list);
    for (const rel of list) {
      let st; try { st = fs.statSync(path.join(this.dir, rel)); } catch (e) { continue; }
      seen.add(rel); const old = this.files.get(rel);
      if (old && old.mtime === st.mtimeMs && old.size === st.size) continue;
      try { const e = this.loadRel(rel); if (e) { this.files.set(rel, e); changed = true; } } catch (e) { /* skip unreadable file */ }
    }
    for (const f of [...this.files.keys()]) if (!seen.has(f)) { this.files.delete(f); changed = true; }
    if (this.assignGroups()) changed = true;
    for (const c of OTHER_COLS) {
      const fp = path.join(this.dir, '.galaxy', c + '.json'); let st = null; try { st = fs.statSync(fp); } catch (e) { /* none */ }
      const key = st ? st.mtimeMs + ':' + st.size : '';
      if (this.colStat[c] === key) continue; this.colStat[c] = key; changed = true;
      try { this.cols[c] = st ? JSON.parse(fs.readFileSync(fp, 'utf8')) : {}; } catch (e) { this.cols[c] = {}; }
    }
    if (changed) this.version++;
    return this.version;
  }
  /* Topics with no group get one, remembered in .galaxy/groups.json so the user's own files stay untouched. */
  assignGroups() {
    const per = new Map(); const ungrouped = [];
    for (const [, v] of this.files) { const t = v.topic; const g = t.group || this.groups[t.id]; if (g) per.set(g, (per.get(g) || 0) + 1); else ungrouped.push(t); }
    if (!ungrouped.length) return false;
    ungrouped.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); let k = 0;
    for (const t of ungrouped) { for (;; k++) { const g = sysName(k); if ((per.get(g) || 0) < 25) { this.groups[t.id] = g; per.set(g, (per.get(g) || 0) + 1); break; } } }
    try { atomicWrite(path.join(this.dir, '.galaxy', 'groups.json'), JSON.stringify(this.groups)); } catch (e) { /* retry next time */ }
    return true;
  }
  topicList() { this.refresh(); const ids = new Map(); const out = []; for (const [file, v] of this.files) { const t = { ...v.topic, group: v.topic.group || this.groups[v.topic.id] || '' }; if (ids.has(t.id)) continue; ids.set(t.id, 1); out.push({ ...t, file, notes: v.notes }); } return out; }
  find(ref) { const q = String(ref || '').trim().toLowerCase(); if (!q) return null; const all = this.topicList(); return all.find((t) => t.id.toLowerCase() === q) || all.find((t) => t.name.toLowerCase() === q) || null; }
  snapshot() {
    const topics = {}, notes = {};
    this.topicList().forEach((t) => { topics[t.id] = { name: t.name, hue: 205, summary: t.summary, group: t.group, createdAt: t.createdAt }; t.notes.forEach((n) => { notes[n.id] = { topicId: n.topicId, text: n.text, createdAt: n.createdAt, by: n.by }; }); });
    return { version: this.version, topics, notes, chat: this.cols.chat || {}, meta: this.cols.meta || {}, truncated: this.truncated };
  }
  nextGroup() { const per = new Map(); this.topicList().forEach((t) => { if (t.group) per.set(t.group, (per.get(t.group) || 0) + 1); }); for (let k = 0; ; k++) { const g = sysName(k); if ((per.get(g) || 0) < 25) return g; } }
  newFileFor(name, id) { const want = safeName(name) + '.md'; return this.files.has(want) || fs.existsSync(path.join(this.dir, want)) ? safeName(name) + ' (' + id + ').md' : want; }
  /* Re-read the file from disk right before changing it, so edits made in Obsidian meanwhile are kept. */
  modify(rel, fn) {
    const e = this.loadRel(rel); if (!e) throw new Error('file too large to edit: ' + rel);
    e.touched = new Set(); fn(e);
    const full = path.join(this.dir, rel); atomicWrite(full, serialize(e));
    const st = fs.statSync(full); const fresh = parseFile(fs.readFileSync(full, 'utf8'), rel, st);
    this.files.set(rel, { mtime: st.mtimeMs, size: st.size, ...fresh }); this.version++;
    return this.files.get(rel);
  }
  createTopic({ id, name, summary = '', group, createdAt }) {
    name = String(name || '').trim().slice(0, 60); if (!name) throw new Error('name is empty');
    const dup = this.topicList().find((t) => t.name.toLowerCase() === name.toLowerCase()); if (dup) return { ...dup, existing: true };
    let tid = okId(id) ? id : slug(name); const used = new Set(this.topicList().map((t) => t.id)); while (used.has(tid)) tid += '-' + Math.random().toString(36).slice(2, 5);
    const t = { id: tid, name, hue: 205, summary: String(summary || '').slice(0, 300), group: group === undefined || group === '' ? this.nextGroup() : String(group).slice(0, 30), createdAt: createdAt && !isNaN(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : new Date().toISOString() };
    const rel = this.newFileFor(name, tid); const e = { topic: t, notes: [], fmLines: null, pre: '', hasPre: false, nl: '\n', created: true, touched: new Set() };
    atomicWrite(path.join(this.dir, rel), serialize(e)); this.refresh(); this.version++;
    return { ...t, existing: false };
  }
  addNote(ref, text, by = 'claude', extra = {}) {
    const t = this.find(ref); if (!t) throw new Error('no such topic: ' + ref);
    text = String(text || '').trim().slice(0, 4000); if (!text) throw new Error('text is empty');
    if (t.notes.some((n) => n.text.trim() === text)) return { skipped: 'duplicate' };
    const note = { id: okId(extra.id) ? extra.id : newId(), topicId: t.id, text, createdAt: extra.createdAt && !isNaN(Date.parse(extra.createdAt)) ? new Date(extra.createdAt).toISOString() : new Date().toISOString(), by: String(by || 'user').slice(0, 20) };
    this.modify(t.file, (e) => { e.notes.push(note); }); return { ok: true, id: note.id, topicId: t.id };
  }
  updateTopic(id, patch) {
    const t = this.find(id); if (!t) throw new Error('no such topic');
    const rel = t.file;
    if (patch.summary !== undefined || patch.group !== undefined) this.modify(t.file, (e) => {
      if (patch.summary !== undefined) { e.topic.summary = String(patch.summary).slice(0, 600); e.touched.add('summary'); }
      if (patch.group !== undefined) { const g = String(patch.group).trim().slice(0, 30); if (e.fmLines && e.fmLines.some((l) => l.startsWith('group:'))) { e.topic.group = g; e.touched.add('group'); } else { this.groups[t.id] = g; atomicWrite(path.join(this.dir, '.galaxy', 'groups.json'), JSON.stringify(this.groups)); } }
    });
    if (patch.name !== undefined) {
      const nm = String(patch.name).trim().slice(0, 60);
      if (nm && nm !== t.name) { const dir = path.posix.dirname(rel); const nrel = (dir === '.' ? '' : dir + '/') + safeName(nm) + '.md'; if (!fs.existsSync(path.join(this.dir, nrel))) { fs.renameSync(path.join(this.dir, rel), path.join(this.dir, nrel)); this.files.delete(rel); this.refresh(); this.version++; } }
    }
  }
  deleteTopic(ref) {
    const t = this.find(ref); if (!t) throw new Error('no such topic: ' + ref);
    const trash = path.join(this.dir, '_deleted'); fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(path.join(this.dir, t.file), path.join(trash, new Date().toISOString().replace(/[:.]/g, '-') + ' ' + t.file.replace(/\//g, ' - ')));
    this.files.delete(t.file); this.version++; return { name: t.name, notes: t.notes.length };
  }
  findNote(noteId) { for (const t of this.topicList()) { const n = t.notes.find((x) => x.id === noteId); if (n) return { t, n }; } return null; }
  updateNote(noteId, text) {
    const f = this.findNote(noteId); if (!f) throw new Error('no such note: ' + noteId);
    if (f.n.readonly) throw new Error('That text was written in the file by hand, so it is read-only here. Add a new note instead.');
    text = String(text || '').trim().slice(0, 4000); if (!text) throw new Error('text is empty');
    this.modify(f.t.file, (e) => { const n = e.notes.find((x) => x.id === noteId); if (!n) throw new Error('note vanished'); n.text = text; }); return { ok: true, id: noteId };
  }
  deleteNote(noteId) {
    const f = this.findNote(noteId); if (!f) return false;
    if (f.n.readonly) throw new Error('That text was written in the file by hand. Edit the file itself to remove it.');
    this.modify(f.t.file, (e) => { e.notes = e.notes.filter((x) => x.id !== noteId); }); return true;
  }
  setCol(c, id, v) { const cur = { ...(this.cols[c] || {}) }; if (v === null) delete cur[id]; else cur[id] = v; this.cols[c] = cur; const fp = path.join(this.dir, '.galaxy', c + '.json'); atomicWrite(fp, JSON.stringify(cur)); const st = fs.statSync(fp); this.colStat[c] = st.mtimeMs + ':' + st.size; this.version++; }
  /* Writes from the viewer. */
  put(c, id, v) {
    if (!okId(id) || !v || typeof v !== 'object') throw new Error('bad request');
    if (OTHER_COLS.has(c)) { this.setCol(c, id, v); return; }
    if (c === 'topics') {
      const t = this.find(id);
      if (t) this.updateTopic(t.id, { name: v.name, summary: v.summary, group: v.group });
      else this.createTopic({ id, name: v.name, summary: v.summary, group: v.group || '', createdAt: v.createdAt });
      return;
    }
    if (c === 'notes') {
      if (!okId(v.topicId)) throw new Error('bad topic');
      const t = this.find(v.topicId); if (!t) throw new Error('no such topic');
      if (t.notes.some((n) => n.id === id)) this.updateNote(id, v.text); else this.addNote(t.id, v.text, v.by || 'user', { id, createdAt: v.createdAt });
      return;
    }
    throw new Error('unknown collection');
  }
  del(c, id) {
    if (OTHER_COLS.has(c)) { this.setCol(c, id, null); return; }
    if (c === 'topics') { this.deleteTopic(id); return; }
    if (c === 'notes') { this.deleteNote(id); return; }
    throw new Error('unknown collection');
  }
}
