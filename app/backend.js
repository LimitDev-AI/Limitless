/* Galaxy Brain backend: local storage, chat provider, settings, import and export.
   Everything stays in this browser. The only network calls are the ones you configure for chat. */
(() => {
  'use strict';
  const LS_KEY = 'galaxy-brain-settings', LS_BOARD = 'galaxy-brain-onboarded';
  const SRV = window.GALAXY_SERVER || null;
  const DEFAULTS = { name: '', aiName: SRV ? 'Claude' : 'Assistant', provider: 'anthropic', apiKey: '', model: 'claude-sonnet-5-5', baseUrl: '' };
  const PROVIDERS = {
    anthropic: { label: 'Anthropic (Claude)', model: 'claude-sonnet-5-5', base: 'https://api.anthropic.com' },
    openai: { label: 'OpenAI-compatible (OpenAI, Ollama, LM Studio, OpenRouter...)', model: 'gpt-4o-mini', base: 'https://api.openai.com/v1' }
  };
  let S = { ...DEFAULTS };
  try { Object.assign(S, JSON.parse(localStorage.getItem(LS_KEY) || '{}')); } catch (e) { /* storage unavailable */ }
  const persistSettings = () => { try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) { /* storage unavailable */ } };
  const fire = () => window.dispatchEvent(new CustomEvent('galaxy-settings'));

  /* ---------- names ---------- */
  const aiName = () => (S.aiName || '').trim() || 'Assistant';
  const userName = () => (S.name || '').trim();
  /* The page's text was written for one person; this swaps in this person's names. */
  function T(s, who) {
    if (typeof s !== 'string') return s;
    const n = userName();
    return s.replace(/Claude/g, aiName())
      .replace(/Jake[’']s/g, n ? n + '’s' : (who ? 'the user’s' : 'your'))
      .replace(/Jake/g, n || who || 'you');
  }
  function aiConfigured() {
    if (SRV) return true;
    if (S.provider === 'anthropic') return !!S.apiKey.trim();
    return !!(S.baseUrl.trim() || S.apiKey.trim());
  }

  /* ---------- local database (IndexedDB, mirrored in memory) ---------- */
  const cols = new Map(), listeners = new Map();
  let idb = null, persistent = true;
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('galaxy-brain') : null;
  const colMap = (c) => { let m = cols.get(c); if (!m) { m = new Map(); cols.set(c, m); } return m; };
  function openIDB() {
    return new Promise((resolve) => {
      if (SRV || !window.indexedDB) { resolve(null); return; }
      let req; try { req = indexedDB.open('galaxy-brain', 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = () => { req.result.createObjectStore('docs'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }
  function loadAll() {
    if (SRV) return loadServer().then(() => conn(true), () => conn(false)).then(pollServer);
    return new Promise((resolve) => {
      if (!idb) { resolve(); return; }
      const tx = idb.transaction('docs', 'readonly'), st = tx.objectStore('docs'), req = st.openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return; const k = String(c.key), i = k.indexOf('/'); colMap(k.slice(0, i)).set(k.slice(i + 1), c.value); c.continue(); };
      tx.oncomplete = () => resolve(); tx.onerror = () => resolve();
    });
  }
  const api = async (p, body) => {
    const r = await fetch(p, { method: body ? 'POST' : 'GET', headers: { 'x-galaxy-token': SRV.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    if (!r.ok) throw new Error('server ' + r.status); return r.json();
  };
  let srvVer = -1;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function applySnap(s) {
    srvVer = s.version;
    ['topics', 'notes', 'chat', 'meta'].forEach((c) => {
      const next = s[c] || {}, m = colMap(c); let changed = false;
      Object.keys(next).forEach((id) => { if (!same(m.get(id), next[id])) { m.set(id, next[id]); changed = true; } });
      [...m.keys()].forEach((id) => { if (!(id in next)) { m.delete(id); changed = true; } });
      if (changed) notify(c);
    });
  }
  async function loadServer() { applySnap(await api('/api/snapshot')); }
  let connOk = null;
  const conn = (ok) => { if (ok !== connOk) { connOk = ok; window.dispatchEvent(new CustomEvent('galaxy-conn', { detail: { ok } })); } };
  function pollServer() {
    setInterval(async () => { try { const v = (await api('/api/version')).v; conn(true); if (v !== srvVer) await loadServer(); } catch (e) { conn(false); } }, 2500);
  }
  function idbWrite(path, value) {
    if (SRV) { const i = path.indexOf('/'), c = path.slice(0, i), id = path.slice(i + 1); return (value === null ? api('/api/del', { c, id }) : api('/api/put', { c, id, v: value })).then((r) => { srvVer = r.v; conn(true); }, (e) => { conn(false); throw e; }); }
    if (!idb) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction('docs', 'readwrite'), st = tx.objectStore('docs');
      if (value === null) st.delete(path); else st.put(value, path);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
  }
  const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : Math.random().toString(36).slice(2) + Date.now().toString(36));
  const snapOf = (c, q) => {
    let docs = [...colMap(c)].map(([id, v]) => ({ id, v }));
    if (q && q.field) { const f = q.field, d = q.dir === 'desc' ? -1 : 1; docs.sort((a, b) => (a.v[f] < b.v[f] ? -1 : a.v[f] > b.v[f] ? 1 : 0) * d); }
    if (q && q.lim) docs = docs.slice(0, q.lim);
    return { docs: docs.map((d) => ({ id: d.id, data: () => ({ ...d.v }) })), size: docs.length, metadata: { fromCache: false } };
  };
  function notify(c) { const set = listeners.get(c); if (set) set.forEach((l) => { try { l.cb(snapOf(c, l.q)); } catch (e) { console.error(e); } }); const ds = listeners.get('doc:' + c); if (ds) ds.forEach((l) => { try { const v = colMap(c).get(l.id); l.cb({ exists: v !== undefined, id: l.id, data: () => (v ? { ...v } : undefined) }); } catch (e) { console.error(e); } }); }
  async function put(c, id, v) {
    colMap(c).set(id, v); notify(c);
    if (bc) try { bc.postMessage({ c, id, v }); } catch (e) { /* ignore */ }
    try { await idbWrite(c + '/' + id, v); } catch (e) { persistent = false; window.dispatchEvent(new CustomEvent('galaxy-storage-failed')); throw e; }
  }
  async function del(c, id) {
    colMap(c).delete(id); notify(c);
    if (bc) try { bc.postMessage({ c, id, v: null }); } catch (e) { /* ignore */ }
    try { await idbWrite(c + '/' + id, null); } catch (e) { persistent = false; throw e; }
  }
  if (bc && !SRV) bc.onmessage = (ev) => { const m = ev.data; if (!m || typeof m.c !== 'string') return; if (m.v === null) colMap(m.c).delete(m.id); else colMap(m.c).set(m.id, m.v); notify(m.c); };
  function subscribe(key, entry, first) {
    let set = listeners.get(key); if (!set) { set = new Set(); listeners.set(key, set); }
    set.add(entry); Promise.resolve().then(first);
    return () => set.delete(entry);
  }
  const clean = (v) => { const o = {}; Object.keys(v || {}).forEach((k) => { if (v[k] && typeof v[k] === 'object' && v[k].__delete__) return; if (v[k] !== undefined) o[k] = v[k]; }); return o; };
  const query = (c, q) => ({
    orderBy: (field, dir) => query(c, { ...q, field, dir }),
    limit: (n) => query(c, { ...q, lim: n }),
    onSnapshot: (cb) => { const e = { cb, q }; return subscribe(c, e, () => cb(snapOf(c, q))); },
    get: async () => snapOf(c, q)
  });
  const collection = (c) => ({
    ...query(c, {}),
    add: async (v) => { const id = newId(); await put(c, id, clean(v)); return { id }; },
    doc: (id) => docRef(c, id)
  });
  const docRef = (c, id) => ({
    id,
    get: async () => { const v = colMap(c).get(id); return { exists: v !== undefined, id, data: () => (v ? { ...v } : undefined) }; },
    set: (v) => put(c, id, clean(v)),
    update: (v) => { const cur = colMap(c).get(id) || {}, next = { ...cur }; Object.keys(v || {}).forEach((k) => { if (v[k] && typeof v[k] === 'object' && v[k].__delete__) delete next[k]; else next[k] = v[k]; }); return put(c, id, next); },
    delete: () => del(c, id),
    onSnapshot: (cb) => { const e = { cb, id }; return subscribe('doc:' + c, e, () => { const v = colMap(c).get(id); cb({ exists: v !== undefined, id, data: () => (v ? { ...v } : undefined) }); }); }
  });
  const dbApi = { collection, doc: (path) => { const i = path.indexOf('/'); return docRef(path.slice(0, i), path.slice(i + 1)); } };

  /* ---------- chat provider (bring your own key) ---------- */
  const fail = (code, message, text) => Object.assign(new Error(message || code), { code, text });
  async function post(url, headers, body, signal) {
    let r;
    try { r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal }); }
    catch (e) { if (e && e.name === 'AbortError') throw fail('cancelled'); throw fail('network', 'Could not reach the AI service.'); }
    if (!r.ok) {
      let detail = ''; try { const j = await r.json(); detail = (j.error && (j.error.message || j.error)) || ''; } catch (e) { /* no body */ }
      throw fail(r.status === 401 || r.status === 403 ? 'bad_key' : r.status === 429 ? 'rate_limited' : 'http_' + r.status, String(detail).slice(0, 200));
    }
    return r.json();
  }
  async function runTool(tools, name, input) {
    const t = tools.find((x) => x.name === name);
    if (!t) return { ok: false, text: 'unknown tool' };
    try { const out = await t.execute(input || {}); return { ok: true, text: JSON.stringify(out === undefined ? null : out).slice(0, 6000) }; }
    catch (e) { return { ok: false, text: String((e && e.message) || e).slice(0, 300) }; }
  }
  async function sample(input, opts) {
    opts = opts || {};
    if (!aiConfigured()) throw fail('not_configured', 'No API key yet.');
    const turns = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map((m) => ({ role: m.role, content: m.content }));
    const tools = opts.tools || [], model = S.model.trim() || PROVIDERS[S.provider].model;
    let text = '';
    const say = (t) => { if (t) { text += (text ? '\n' : '') + t; if (opts.onText) opts.onText({ text }); } };
    if (S.provider === 'anthropic') {
      const base = (S.baseUrl.trim() || PROVIDERS.anthropic.base).replace(/\/+$/, '');
      const headers = { 'x-api-key': S.apiKey.trim(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
      const msgs = turns.slice();
      const tdefs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: 'object', properties: {} } }));
      for (let i = 0; i < 8; i++) {
        const j = await post(base + '/v1/messages', headers, { model, max_tokens: 1024, messages: msgs, ...(tdefs.length ? { tools: tdefs } : {}) }, opts.signal);
        const blocks = Array.isArray(j.content) ? j.content : [];
        say(blocks.filter((b) => b.type === 'text').map((b) => b.text).join(''));
        const uses = blocks.filter((b) => b.type === 'tool_use');
        if (j.stop_reason !== 'tool_use' || !uses.length) break;
        msgs.push({ role: 'assistant', content: blocks });
        const results = [];
        for (const b of uses) { const r = await runTool(tools, b.name, b.input); results.push({ type: 'tool_result', tool_use_id: b.id, content: r.text, is_error: !r.ok }); }
        msgs.push({ role: 'user', content: results });
      }
    } else {
      const base = (S.baseUrl.trim() || PROVIDERS.openai.base).replace(/\/+$/, '');
      const headers = S.apiKey.trim() ? { authorization: 'Bearer ' + S.apiKey.trim() } : {};
      const msgs = turns.slice();
      const tdefs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema || { type: 'object', properties: {} } } }));
      for (let i = 0; i < 8; i++) {
        const j = await post(base + '/chat/completions', headers, { model, messages: msgs, ...(tdefs.length ? { tools: tdefs } : {}) }, opts.signal);
        const m = j.choices && j.choices[0] && j.choices[0].message; if (!m) break;
        say(typeof m.content === 'string' ? m.content : '');
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        if (!calls.length) break;
        msgs.push({ role: 'assistant', content: m.content || null, tool_calls: calls });
        for (const c of calls) {
          let args = {}; try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) { args = {}; }
          const r = await runTool(tools, c.function.name, args);
          msgs.push({ role: 'tool', tool_call_id: c.id, content: r.text });
        }
      }
    }
    return { text, truncated: false };
  }

  /* ---------- downloads and install ---------- */
  const downloads = { save: async ({ filename, data }) => {
    const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000); return {};
  } };
  let installEvt = null, installed = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', () => { installed = true; installEvt = null; });
  const desktop = { install: {
    state: async () => (installed ? 'installed' : installEvt ? 'available' : 'unavailable'),
    request: async () => { if (!installEvt) return 'failed'; installEvt.prompt(); const r = await installEvt.userChoice; installEvt = null; return r && r.outcome === 'accepted' ? 'installed' : 'failed'; }
  } };

  window.claude = { use: async (name) => ({ db: dbApi, downloads, sample: SRV ? null : sample, desktop }[name] || null) };

  /* ---------- backup, import ---------- */
  const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,120}$/.test(s);
  function backupJson() {
    const out = { app: 'galaxy-brain', version: 1, exportedAt: new Date().toISOString() };
    ['topics', 'notes', 'chat', 'meta'].forEach((c) => { out[c] = {}; colMap(c).forEach((v, id) => { out[c][id] = v; }); });
    return JSON.stringify(out, null, 1);
  }
  async function restoreJson(text) {
    let j; try { j = JSON.parse(text); } catch (e) { throw new Error('That file is not a valid backup.'); }
    if (!j || j.app !== 'galaxy-brain') throw new Error('That file is not a Galaxy Brain backup.');
    let n = 0;
    for (const c of ['topics', 'notes', 'chat', 'meta']) {
      const src = j[c]; if (!src || typeof src !== 'object') continue;
      for (const id of Object.keys(src)) {
        const v = src[id]; if (!okId(id) || !v || typeof v !== 'object') continue;
        if (c === 'topics' && typeof v.name !== 'string') continue;
        if (c === 'notes' && (typeof v.text !== 'string' || typeof v.topicId !== 'string')) continue;
        await put(c, id, clean(v)); n++;
      }
    }
    return n;
  }
  const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega'];
  const sysName = (k) => (k < GREEK.length ? GREEK[k] : GREEK[k % GREEK.length] + ' ' + (Math.floor(k / GREEK.length) + 1));
  const slug = (s) => { const x = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); return x || ('t' + Date.now().toString(36)); };
  /* Each markdown file becomes a star; its text becomes one or more notes. Folders are not used, star systems fill 25 at a time. */
  async function importMarkdown(files) {
    const list = [...files].filter((f) => /\.(md|markdown|txt)$/i.test(f.name)).slice(0, 500);
    const used = colMap('topics'); const per = new Map();
    used.forEach((v) => { if (v.group) per.set(v.group, (per.get(v.group) || 0) + 1); });
    const nextGroup = () => { for (let k = 0; ; k++) { const g = sysName(k); if ((per.get(g) || 0) < 25) { per.set(g, (per.get(g) || 0) + 1); return g; } } };
    let nt = 0, nn = 0;
    for (const f of list) {
      if (f.size > 400000) continue;
      const name = f.name.replace(/\.[^.]+$/, '').trim().slice(0, 60); if (!name) continue;
      let body = (await f.text()).replace(/^---\n[\s\S]*?\n---\n?/, '').trim(); if (!body) continue;
      const stamp = new Date(f.lastModified || Date.now()).toISOString();
      let id = slug(name); while (used.has(id)) id += '-' + Math.random().toString(36).slice(2, 5);
      await put('topics', id, { name, hue: 205, summary: '', group: nextGroup(), createdAt: stamp }); nt++;
      const parts = []; while (body.length && parts.length < 6) { let cut = Math.min(3800, body.length); if (cut < body.length) { const p = body.lastIndexOf('\n\n', cut); if (p > 1200) cut = p; } parts.push(body.slice(0, cut).trim()); body = body.slice(cut).trim(); }
      for (let i = 0; i < parts.length; i++) { if (parts[i]) { await put('notes', newId(), { topicId: id, text: parts[i], createdAt: new Date(Date.parse(stamp) + i).toISOString(), by: 'user' }); nn++; } }
    }
    return { topics: nt, notes: nn };
  }

  /* ---------- settings dialog ---------- */
  const h = (tag, attrs, ...kids) => { const e = document.createElement(tag); Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }); kids.flat().forEach((k) => e.append(k)); return e; };
  let dlg = null;
  function openSettings() {
    if (dlg) return;
    const say = (msg) => { out.textContent = msg; };
    const out = h('p', { class: 'muted small', role: 'status' });
    const f = {
      name: h('input', { id: 'sName', maxlength: '40', autocomplete: 'off', placeholder: 'What should it call you?' }),
      ai: h('input', { id: 'sAi', maxlength: '30', autocomplete: 'off', placeholder: 'Assistant' }),
      prov: h('select', { id: 'sProv' }, Object.entries(PROVIDERS).map(([k, v]) => h('option', { value: k, text: v.label }))),
      key: h('input', { id: 'sKey', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste your API key' }),
      model: h('input', { id: 'sModel', maxlength: '80', autocomplete: 'off' }),
      base: h('input', { id: 'sBase', maxlength: '200', autocomplete: 'off', placeholder: 'Optional. Example for Ollama: http://localhost:11434/v1' })
    };
    f.name.value = S.name; f.ai.value = S.aiName === 'Assistant' ? '' : S.aiName; f.prov.value = S.provider; f.key.value = S.apiKey; f.model.value = S.model; f.base.value = S.baseUrl;
    const row = (label, input, id) => h('div', { class: 'srow' }, h('label', { for: id, text: label }), input);
    const close = () => { dlg.remove(); dlg = null; document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: '' });
    const mdIn = h('input', { type: 'file', multiple: '', accept: '.md,.markdown,.txt', hidden: '' });
    const dirIn = h('input', { type: 'file', multiple: '', webkitdirectory: '', hidden: '' });
    fileIn.addEventListener('change', async () => { const file = fileIn.files[0]; fileIn.value = ''; if (!file) return; try { say('Restored ' + (await restoreJson(await file.text())) + ' items.'); } catch (e) { say(e.message || 'Could not restore.'); } });
    const doMd = async (inp) => { const files = inp.files; if (!files || !files.length) return; say('Importing…'); try { const r = await importMarkdown(files); say('Imported ' + r.topics + (r.topics === 1 ? ' file' : ' files') + ' as stars (' + r.notes + (r.notes === 1 ? ' note).' : ' notes).')); } catch (e) { say('Could not import those files.'); } inp.value = ''; };
    mdIn.addEventListener('change', () => doMd(mdIn)); dirIn.addEventListener('change', () => doMd(dirIn));
    const save = () => {
      S.name = f.name.value.trim(); S.aiName = f.ai.value.trim() || 'Assistant'; S.provider = f.prov.value; S.apiKey = f.key.value.trim();
      S.model = f.model.value.trim() || PROVIDERS[S.provider].model; S.baseUrl = f.base.value.trim(); persistSettings(); try { localStorage.setItem(LS_BOARD, '1'); } catch (e) { /* ignore */ } fire(); close();
    };
    f.prov.addEventListener('change', () => { const was = Object.values(PROVIDERS).some((p) => p.model === f.model.value.trim()); if (was || !f.model.value.trim()) f.model.value = PROVIDERS[f.prov.value].model; });
    dlg = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sTitle' },
      h('div', { class: 'sheet' },
        h('h2', { id: 'sTitle', text: 'Settings' }),
        h('p', { class: 'muted small', text: 'Everything is stored in this browser. Nothing is sent anywhere except the messages you chat with your AI, straight to the provider you choose below.' }),
        row('Your name', f.name, 'sName'), row('Name for your AI', f.ai, 'sAi'),
        h('h3', { text: 'Chat' }),
        row('Provider', f.prov, 'sProv'), row('API key', f.key, 'sKey'), row('Model', f.model, 'sModel'), row('Server address', f.base, 'sBase'),
        h('p', { class: 'muted small', text: 'Your key is saved only in this browser and sent only to the provider above. Use a key with a spending limit, and do not use this on a shared computer.' }),
        h('h3', { text: 'Your data' }),
        h('div', { class: 'srow2' },
          h('button', { class: 'btn', type: 'button', id: 'sExport', text: 'Download backup' }),
          h('button', { class: 'btn', type: 'button', id: 'sRestore', text: 'Restore backup' }),
          h('button', { class: 'btn', type: 'button', id: 'sMd', text: 'Import notes (.md)' }),
          h('button', { class: 'btn', type: 'button', id: 'sDir', text: 'Import a folder' })),
        fileIn, mdIn, dirIn, out,
        h('div', { class: 'srow2 end' }, h('button', { class: 'btn', type: 'button', id: 'sCancel', text: 'Cancel' }), h('button', { class: 'btn primary', type: 'button', id: 'sSave', text: 'Save' }))));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    document.body.append(dlg);
    dlg.querySelector('#sCancel').onclick = close; dlg.querySelector('#sSave').onclick = save;
    dlg.querySelector('#sExport').onclick = () => { downloads.save({ filename: 'galaxy-brain-backup.json', data: backupJson() }).then(() => say('Backup downloaded.')); };
    dlg.querySelector('#sRestore').onclick = () => fileIn.click(); dlg.querySelector('#sMd').onclick = () => mdIn.click(); dlg.querySelector('#sDir').onclick = () => dirIn.click();
    f.name.focus();
  }

  /* ---------- first run ---------- */
  const WELCOME = [
    'Welcome. Every star in this galaxy is a topic, and every tiny star orbiting it is a note.',
    'Left-drag to move, right-drag to turn, scroll or W A S D to fly. Press / to open the Library and search.',
    'Open Settings to add an API key. Then the Chat tab can remember things for you: tell it about your work, goals and ideas and it files them here.'
  ];
  async function firstRun() {
    if (SRV) return;
    let done = false; try { done = !!localStorage.getItem(LS_BOARD); } catch (e) { /* ignore */ }
    if (done) return;
    if (colMap('topics').size === 0) {
      const t = new Date(Date.now() - 5000);
      await put('topics', 'welcome', { name: 'Welcome', hue: 205, summary: 'How this galaxy works.', group: 'Alpha', createdAt: t.toISOString() });
      for (let i = 0; i < WELCOME.length; i++) await put('notes', newId(), { topicId: 'welcome', text: WELCOME[i], createdAt: new Date(t.getTime() + i).toISOString(), by: 'user' });
    }
    try { localStorage.setItem(LS_BOARD, '1'); } catch (e) { /* ignore */ }
    setTimeout(openSettings, 900);
  }

  window.GalaxyLocal = { T, aiName, userName, aiConfigured, openSettings, isPersistent: () => persistent, ready: null };
  window.GalaxyLocal.ready = (async () => { idb = await openIDB(); if (!idb && !SRV) persistent = false; await loadAll(); await firstRun(); })();
  const origUse = window.claude.use; window.claude.use = async (n) => { await window.GalaxyLocal.ready; return origUse(n); };
})();
