'use strict';
/* Claude File - front end.
   The window never waits on the disk: every listing is streamed from a background
   thread, shown as it arrives, and can be stopped or abandoned at any moment. */

const T = window.__TAURI__;
const invoke = T.core.invoke;
const Channel = T.core.Channel;
const $ = (s) => document.querySelector(s);
const HOME = '::home';
const HIDDEN = 2, CLOUD = 0x1000 | 0x40000 | 0x400000, READONLY = 1, PINNED = 0x80000;
const ICON_URL = 'http://cf.localhost/icon?n=';
const THUMB_URL = 'http://cf.localhost/thumb?p=';

const PRESETS = [
  { name: 'Claude Dark', bg: '#1f1d1a', text: '#ece7df', accent: '#d97757' },
  { name: 'Midnight', bg: '#0f1420', text: '#e3e8f4', accent: '#5b9dff' },
  { name: 'Mocha', bg: '#1e1e2e', text: '#cdd6f4', accent: '#cba6f7' },
  { name: 'Forest', bg: '#131c16', text: '#dfeadf', accent: '#58c27d' },
  { name: 'Neon', bg: '#0d0714', text: '#f1e6ff', accent: '#ff3df0' },
  { name: 'Sunset', bg: '#2a1215', text: '#ffe9dc', accent: '#ff8a3d' },
  { name: 'Paper', bg: '#f7f5f0', text: '#23211d', accent: '#c2603f' },
  { name: 'Snow', bg: '#ffffff', text: '#1b1f24', accent: '#0b6bcb' },
];

const DEFAULTS = {
  theme: { bg: '#1f1d1a', text: '#ece7df', accent: '#d97757' },
  savedThemes: [],
  view: 'details',
  sort: { key: 'name', dir: 1 },
  showHidden: false,
  showExt: true,
  preview: false,
  thumbnails: true,
  statusBar: true,
  sidebar: true,
  singleClick: false,
  compact: false,
  foldersFirst: true,
  confirmDelete: true,
  allowPermanentDelete: false,
  restoreTabs: true,
  appMenu: true,
  intro: true,
  linux: false,
  showSystem: false,
  tutorialDone: false,
  seerWrap: true,
  seerFont: 14,
  autoUpdate: true,
  keepDeep: false,
  zebra: false,
  animations: true,
  fontSize: 13,
  radius: 6,
  iconSize: 72,
  font: 'Segoe UI',
  icons: { folder: '', ext: {}, paths: {} },
  pinned: [],
  mods: {},
  customCss: '',
  extract: { show: true, tool: 'builtin' },
  compress: { format: 'zip' },
  session: { tabs: [], active: 0 },
};

const TOGGLES = [
  ['showHidden', 'Show hidden files', 'Secret system files such as desktop.ini have their own switch under Dangerous'],
  ['showExt', 'Show file extensions', 'photo.png instead of photo'],
  ['preview', 'Preview pane', 'Details, pictures and text of the selected item on the right'],
  ['thumbnails', 'Picture thumbnails', 'In Grid view and the preview pane. Online-only files are never downloaded for this'],
  ['statusBar', 'Status bar', 'Item counts and load time along the bottom'],
  ['sidebar', 'Sidebar', 'Quick access and drives on the left'],
  ['singleClick', 'Single-click to open', 'Off = double-click, like Windows'],
  ['compact', 'Compact mode', 'Tighter rows, more items on screen'],
  ['foldersFirst', 'Folders before files', ''],
  ['zebra', 'Striped rows', 'Alternating row shading in Details view'],
  ['animations', 'Animations', 'Loading bar and switch animations'],
  ['confirmDelete', 'Ask before deleting', 'Deleted items always go to the Recycle Bin'],
  ['allowPermanentDelete', 'Allow Shift+Delete to delete forever', 'Off = Shift+Delete also uses the Recycle Bin'],
  ['restoreTabs', 'Reopen my tabs on start', ''],
  ['appMenu', 'App options in the right-click menu', 'Adds what your other apps offer, such as Edit with Notepad++, 7-Zip and WinRAR'],
];

const KINDS = {
  image: 'png jpg jpeg gif webp bmp ico svg avif jfif tif tiff heic psd',
  video: 'mp4 mkv avi mov webm wmv flv m4v mpg mpeg',
  audio: 'mp3 wav flac ogg m4a aac wma opus mid',
  doc: 'pdf doc docx txt md rtf odt xls xlsx csv ppt pptx epub log',
  archive: 'zip rar 7z tar gz bz2 xz iso cab',
  code: 'js ts jsx tsx py rs c cpp h cs java go rb php html htm css json xml yml yaml toml sh ps1 bat cmd lua sql ini cfg',
  exe: 'exe msi dll sys appx msix lnk com scr',
};
const KIND_OF = {};
for (const k in KINDS) for (const x of KINDS[k].split(' ')) KIND_OF[x] = k;
const THUMBABLE = new Set('png jpg jpeg gif webp bmp ico svg avif jfif'.split(' '));
const TEXTY = new Set((KINDS.code + ' txt md log csv').split(' '));
const KIND_LABEL = { image: 'image', video: 'video', audio: 'audio', archive: 'archive' };

let S = structuredClone(DEFAULTS);
const state = { fullSystem: false, app: null, deep: false, deepInfo: null, tabs: [], active: 0, clip: null, home: null, mods: [], modRun: {}, modErr: {}, reqSeq: 1, tabSeq: 1 };

// ------------------------------------------------------------------ utils
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const numFmt = new Intl.NumberFormat();
const fmtDate = (ms) => (ms > 0 ? dateFmt.format(ms) : '');
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return (b >= 100 ? b.toFixed(0) : b.toFixed(1)) + ' ' + u[i];
}
// A volume without a drive letter is addressed as \\?\Volume{GUID}\ (deep system access).
const VOLROOT = /^\\\\\?\\Volume\{[0-9a-f-]+\}\\?$/i;
const volRootOf = (p) => (/^\\\\\?\\Volume\{[0-9a-f-]+\}\\/i.exec(p) || [''])[0];
function volLabel(root) {
  const v = state.deepInfo && state.deepInfo.volumes.find((x) => x.path.toLowerCase() === root.toLowerCase());
  return v ? volName(v) : 'Hidden volume';
}
const volName = (v) => v.label || (v.fs === 'FAT32' && v.total < 2e9 ? 'EFI / boot volume' : v.fs ? `${v.fs} volume` : 'Hidden volume');
function normPath(p) {
  p = String(p).trim().replace(/^"|"$/g, '').replace(/\//g, '\\');
  if (p === HOME || p === '') return HOME;
  if (VOLROOT.test(p)) return p.endsWith('\\') ? p : p + '\\';
  if (/^[a-zA-Z]:$/.test(p)) return p.toUpperCase() + '\\';
  if (p.length > 3) p = p.replace(/\\+$/, '');
  return p;
}
const join = (dir, name) => (dir.endsWith('\\') ? dir + name : dir + '\\' + name);
function parentOf(p) {
  if (p === HOME || VOLROOT.test(p)) return HOME;
  if (volRootOf(p)) {
    const up = p.slice(0, p.lastIndexOf('\\'));
    return VOLROOT.test(up) ? up + '\\' : up;
  }
  if (p.startsWith('\\\\')) {
    const parts = p.slice(2).split('\\');
    return parts.length <= 2 ? HOME : '\\\\' + parts.slice(0, -1).join('\\');
  }
  const i = p.lastIndexOf('\\');
  if (p.length <= 3 || i < 0) return HOME;
  return i <= 2 ? p.slice(0, 3) : p.slice(0, i);
}
function baseName(p) {
  if (p === HOME) return 'This PC';
  if (VOLROOT.test(p)) return volLabel(p);
  if (p.length <= 3) return p.slice(0, 2);
  return p.slice(p.lastIndexOf('\\') + 1);
}
function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
const kindOf = (e) => (e.kind === 'drive' ? 'drive' : e.d ? 'folder' : KIND_OF[extOf(e.n)] || 'file');
function typeName(e) {
  if (e.kind === 'drive') return e.driveKind || 'Drive';
  if (e.d) return 'Folder';
  const x = extOf(e.n);
  if (!x) return 'File';
  const k = KIND_OF[x];
  return x.toUpperCase() + ' ' + (KIND_LABEL[k] || 'file');
}
function displayName(e) {
  if (S.showExt || e.d || e.kind) return e.n;
  const i = e.n.lastIndexOf('.');
  return i > 0 ? e.n.slice(0, i) : e.n;
}
const keyOf = (e) => e.p || e.n;
/** A protected system file: Windows marks it both Hidden and System (desktop.ini, pagefile.sys...). */
const isSys = (e) => (e.a & 6) === 6 && !e.kind;
// program files
const RUN_DIRECT = new Set(['exe', 'com', 'msi', 'bat', 'cmd', 'scr']);
const RUN_TERMINAL = new Set(['py', 'pyw', 'jar']); // need an interpreter, so they run in a terminal that stays open
const RUN_TERMINAL_TOO = new Set(['exe', 'com', 'bat', 'cmd', 'ps1']);
const LINUX_OPEN = new Set(['sh', 'run', 'appimage']);
const LINUX_MAYBE = new Set(['sh', 'run', 'appimage', 'bin', 'out', 'elf', '']);
const runProgram = (path, how) => invoke('run_program', { path, how }).catch(fail);
const cur = () => state.tabs[state.active];
const fullPath = (tab, e) => e.p || join(tab.path, e.n);
const svg = (kind) => `<svg class="t-${kind}"><use href="#i-${kind}"/></svg>`;
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
function merge(def, got) {
  if (got === null || typeof got !== 'object' || Array.isArray(got) !== Array.isArray(def)) return structuredClone(def);
  if (Array.isArray(def)) return got;
  const out = {};
  for (const k in def) {
    const d = def[k], g = got[k];
    if (g === undefined || g === null || typeof g !== typeof d || Array.isArray(g) !== Array.isArray(d)) out[k] = structuredClone(d);
    else if (d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).length && !['ext', 'paths', 'mods'].includes(k)) out[k] = merge(d, g);
    else out[k] = g;
  }
  return out;
}
/** Wait for a promise, but never longer than ms. */
const within = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Timed out')), ms))]);

// ------------------------------------------------------------------ toasts & dialogs
function toast(msg, opt = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (opt.err ? ' err' : '');
  const span = document.createElement('span');
  span.textContent = msg;
  el.append(span);
  const h = { el, set: (t) => (span.textContent = t), close: () => el.remove() };
  if (opt.action) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = opt.action;
    b.onclick = () => opt.onAction(h);
    el.append(b);
  }
  $('#toasts').append(el);
  if (!opt.sticky) setTimeout(h.close, opt.err ? 7000 : 3200);
  return h;
}
const fail = (e) => toast(String(e && e.message ? e.message : e), { err: true });

let modalClose = null;
function openModal(html, onClose) {
  const m = $('#modal');
  m.innerHTML = `<div class="dlg">${html}</div>`;
  m.hidden = false;
  modalClose = () => { m.hidden = true; m.innerHTML = ''; modalClose = null; onClose && onClose(); $('#list').focus(); };
  return m.firstElementChild;
}
function ask(title, value = '', okLabel = 'OK', hint = '') {
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; res(v); modalClose && modalClose(); } };
    const d = openModal(`<h3>${esc(title)}</h3>${hint ? `<p>${esc(hint)}</p>` : ''}<input type="text" spellcheck="false"><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>${esc(okLabel)}</button></div>`, () => finish(null));
    const inp = d.querySelector('input');
    inp.value = value;
    inp.focus();
    const dot = value.lastIndexOf('.');
    inp.setSelectionRange(0, dot > 0 ? dot : value.length);
    inp.onkeydown = (e) => { if (e.key === 'Enter') finish(inp.value); e.stopPropagation(); if (e.key === 'Escape') finish(null); };
    d.querySelector('[data-ok]').onclick = () => finish(inp.value);
    d.querySelector('[data-x]').onclick = () => finish(null);
  });
}
function confirmDlg(title, msg, okLabel = 'OK', danger = false, cancelLabel = 'Cancel', waitSecs = 0) {
  if (waitSecs) return slowConfirm(title, msg, okLabel, cancelLabel, waitSecs);
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; res(v); modalClose && modalClose(); } };
    const d = openModal(`<h3>${esc(title)}</h3><p>${esc(msg)}</p><div class="acts"><button class="btn" data-x>${esc(cancelLabel)}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okLabel)}</button></div>`, () => finish(false));
    const ok = d.querySelector('[data-ok]');
    ok.focus();
    ok.onclick = () => finish(true);
    d.querySelector('[data-x]').onclick = () => finish(false);
  });
}

/** A danger pop-up whose Yes button only unlocks after a few seconds, so it can't be clicked through by reflex. */
function slowConfirm(title, msg, okLabel, cancelLabel, secs) {
  return new Promise((res) => {
    let done = false, timer = 0;
    const finish = (v) => { if (!done) { done = true; clearInterval(timer); res(v); modalClose && modalClose(); } };
    const d = openModal(`<div class="bigwarn">⚠</div><h3 class="warn">${esc(title)}</h3><p>${esc(msg)}</p><div class="acts"><button class="btn primary" data-x>${esc(cancelLabel)}</button><button class="btn danger" data-ok disabled>${esc(okLabel)} (${secs})</button></div>`, () => finish(false));
    d.classList.add('dangerdlg');
    const ok = d.querySelector('[data-ok]'), no = d.querySelector('[data-x]');
    no.focus();
    let left = secs;
    timer = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(timer); ok.disabled = false; ok.textContent = okLabel; } else ok.textContent = `${okLabel} (${left})`;
    }, 1000);
    ok.onclick = () => finish(true);
    no.onclick = () => finish(false);
  });
}

// ------------------------------------------------------------------ settings: load / save / apply
/** The settings as saved to disk. All installs on a PC share this file, so the full system
    edition never writes its forced values into it - another (normal) install would inherit them. */
function settingsJson() {
  if (!state.fullSystem) return JSON.stringify(S, null, 1);
  const keep = {};
  for (const k of ['linux', 'showSystem', 'keepDeep', 'autoUpdate']) keep[k] = state.realDanger && k in state.realDanger ? state.realDanger[k] : DEFAULTS[k];
  return JSON.stringify({ ...S, ...keep }, null, 1);
}
const saveSettings = debounce(() => {
  S.session = { tabs: state.tabs.map((t) => t.path), active: state.active };
  invoke('save_settings', { json: settingsJson() }).catch(() => {});
  syncManifest();
}, 250);
/** Mirrors the on/off settings, themes and tutorial state into manifest.json next to the program. */
function manifestOnOff() {
  const onOff = {};
  for (const [k, v] of Object.entries(S)) if (typeof v === 'boolean' && k !== 'tutorialDone') onOff[k] = v;
  return onOff;
}
function syncManifest() {
  const onOff = manifestOnOff();
  invoke('update_manifest', { patch: {
    tutorial: !S.tutorialDone, // true = the first-run tutorial has not been finished yet
    settings: onOff,
    theme: { ...S.theme },
    themes: S.savedThemes.map((t) => ({ name: t.name, bg: t.bg, text: t.text, accent: t.accent })),
  } }).catch(() => {});
}

function lum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
}
let rowH = 30;
function applySettings() {
  if (state.fullSystem) { S.linux = true; S.showSystem = true; S.keepDeep = true; S.autoUpdate = true; } // full system edition: dangerous settings always on; updates from the full system channel
  const r = document.documentElement;
  r.style.setProperty('--bg', S.theme.bg);
  r.style.setProperty('--text', S.theme.text);
  r.style.setProperty('--accent', S.theme.accent);
  r.style.setProperty('--on-accent', lum(S.theme.accent) > 0.4 ? '#141414' : '#ffffff');
  r.style.setProperty('--font-size', S.fontSize + 'px');
  r.style.setProperty('--radius', S.radius + 'px');
  r.style.setProperty('--font', `"${S.font}", "Segoe UI", system-ui, sans-serif`);
  r.dataset.mode = lum(S.theme.bg) > 0.4 ? 'light' : 'dark';
  const b = document.body.classList;
  b.toggle('compact', S.compact);
  b.toggle('zebra', S.zebra);
  b.toggle('no-anim', !S.animations);
  b.toggle('no-status', !S.statusBar);
  b.toggle('no-sidebar', !S.sidebar);
  b.toggle('has-preview', S.preview);
  try {
    localStorage.setItem('cf-intro', S.intro ? '1' : '0');
    localStorage.setItem('cf-theme', JSON.stringify(S.theme));
  } catch (e) { /* only used to start the opening animation in the right colors */ }
  $('#userCss').textContent = S.customCss || '';
  $('#content').className = 'v-' + S.view;
  for (const x of document.querySelectorAll('#viewSeg button')) x.classList.toggle('on', x.dataset.view === S.view);
  applyMods();
  measure();
  renderAll();
}
function measure() {
  rowH = parseFloat(getComputedStyle($('#list')).getPropertyValue('--row-h')) || 30;
}

// ------------------------------------------------------------------ opening animation & font picker
const introEl = $('#intro');
let introTimers = [];
function endIntro() {
  if (introEl.hidden || introEl.classList.contains('out')) return;
  introTimers.forEach(clearTimeout);
  introEl.classList.add('out');
  introTimers = [setTimeout(() => { introEl.hidden = true; }, 700)];
}
const deepIntroShowing = () => !introEl.hidden && introEl.classList.contains('deepintro') && !introEl.classList.contains('out');
function playIntro() {
  introTimers.forEach(clearTimeout);
  introEl.hidden = true;
  introEl.classList.remove('out', 'deepintro');
  void introEl.offsetWidth; // restart the CSS animations from the beginning
  introEl.hidden = false;
  introTimers = [setTimeout(endIntro, 2150)];
}
// Normal start: the animation ends by itself, and a click or key skips it.
// Deep system access: the warning stays until its small X is clicked.
if (!introEl.hidden && !introEl.classList.contains('deepintro')) introTimers = [setTimeout(endIntro, 2150)];
introEl.addEventListener('mousedown', (ev) => { if (!deepIntroShowing() || ev.target.closest('#deepIntroX')) endIntro(); });

// ------------------------------------------------------------------ version & updates
// The newest version is announced in version.json in the GitHub repository.
const UPDATE_URL = 'https://raw.githubusercontent.com/DemianSu/Claude-file/main/version.json';
// The full system edition updates from its own channel (the full-system branch), never the normal one.
const UPDATE_URL_FULL = 'https://raw.githubusercontent.com/DemianSu/Claude-file/full-system/version.json';
const updateChannel = () => (state.fullSystem ? UPDATE_URL_FULL : UPDATE_URL);
const vparts = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
function isNewer(a, b) {
  const x = vparts(a), y = vparts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
  return false;
}
async function checkForUpdate(manual = false, url = updateChannel()) {
  // The full system edition updates (from its own channel) even while in deep access;
  // the normal edition pauses update checks during deep access.
  if (state.deep && !state.fullSystem) { if (manual) toast('Updates are paused during deep system access.'); return; }
  try {
    if (!state.app) state.app = await within(invoke('app_info'), 4000);
    const r = await within(fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' }), 9000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const m = await r.json();
    if (m && m.version && isNewer(m.version, state.app.version)) showUpdate(m);
    else if (manual) toast(`You have the newest version (${state.app.version}).`);
  } catch (e) {
    if (manual) toast("Couldn't check for updates. Check your internet connection and try again.", { err: true });
  }
}
/** The update pop-up sits above everything else in the window. */
function showUpdate(m) {
  if ($('#update')) return;
  if (!introEl.hidden || tour.on) { setTimeout(() => showUpdate(m), 400); return; } // wait for the opening animation / tutorial
  const notes = Array.isArray(m.notes) ? m.notes.slice(0, 6) : [];
  const el = document.createElement('div');
  el.id = 'update';
  el.innerHTML = `<div class="up-card">
    <svg class="up-logo" viewBox="0 0 24 24"><use href="#i-folder"/></svg>
    <div class="up-tag">Update available</div>
    <h3>Claude File ${esc(m.version)}</h3>
    <p>You have version ${esc(state.app.version)}. The update keeps all your settings, icons and mods.</p>
    ${notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <div class="up-bar"><i></i></div>
    <div class="up-status"></div>
    <div class="up-acts"><button class="btn" data-up="later">Later</button><button class="btn primary" data-up="now">Update now</button></div>
  </div>`;
  document.body.append(el);
  const close = () => el.remove();
  const status = (t, bad) => { const s = el.querySelector('.up-status'); s.textContent = t; s.classList.toggle('bad', !!bad); };
  const bar = (f) => { el.querySelector('.up-bar i').style.width = Math.round(100 * f) + '%'; };
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-up]');
    if (!b) return;
    if (b.dataset.up === 'later') return close();
    el.classList.add('busy');
    try {
      status('Connecting to GitHub…');
      const r = await fetch(m.download, { cache: 'no-store' });
      if (!r.ok) throw new Error('The download failed (' + r.status + ').');
      const total = +r.headers.get('content-length') || m.size || 0;
      const reader = r.body.getReader();
      const chunks = [];
      let done = 0;
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        chunks.push(value);
        done += value.length;
        bar(total ? 0.9 * done / total : 0.4);
        status(`Downloading version ${m.version}…  ${(done / 1048576).toFixed(1)}${total ? ' of ' + (total / 1048576).toFixed(1) : ''} MB`);
      }
      const bytes = new Uint8Array(done);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.length; }
      status('Checking the download…');
      bar(0.93);
      if (m.size && done !== m.size) throw new Error("The download is incomplete. Nothing was changed.");
      if (m.sha256 && window.crypto && crypto.subtle) {
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
        if (hash !== String(m.sha256).toLowerCase()) throw new Error("The download doesn't match the published version. Nothing was changed.");
      }
      status('Installing…');
      bar(0.97);
      await invoke('save_settings', { json: settingsJson() });
      await invoke('apply_update', bytes, { headers: { 'cf-version': String(m.version) } });
      status('Restarting Claude File…');
      bar(1);
      setTimeout(() => invoke('exit_app'), 500);
    } catch (e) {
      el.classList.remove('busy');
      bar(0);
      status('Update failed: ' + (e && e.message ? e.message : e), true);
      el.querySelector('[data-up="now"]').textContent = 'Try again';
    }
  });
}

// ------------------------------------------------------------------ first-run tutorial
const TOUR = [
  { title: 'Welcome to Claude File', text: 'A fast file explorer that is yours to restyle - and that never gets stuck on a folder. Here is a 30-second tour.' },
  { title: 'Your places', text: 'Jump to Desktop, Downloads, your drives and any folder you pin. Right-click a folder to pin it here or give it its own icon.', target: '#sidebar' },
  { title: 'Where you are', text: 'Click any part of the path to jump back to it. Click the empty space (or press Ctrl+L) to type a path yourself.', target: '#address' },
  { title: 'Find things fast', text: 'Just type to filter the folder instantly. Press Enter to search inside every subfolder too.', target: '#filterBox' },
  { title: 'Tabs', text: 'Keep several folders open at once. Ctrl+T opens a tab, Ctrl+W closes it, and middle-clicking a folder opens it in a new one.', target: '#tabs' },
  { title: 'Three ways to look', text: 'Details, List, or Grid with picture thumbnails. Pick what fits the folder.', target: '#viewSeg' },
  { title: 'Your files', text: 'Double-click to open. Right-click for much more: Extract, Compress to…, Run program, Delete, and whatever your other apps offer. Folder being slow? Press Esc - the app never locks up.', target: '#list', inside: true },
  { title: 'Make it yours', text: 'Colors, themes, fonts, your own PNG icons, mods and switches all live in Settings. You can replay this tour from there any time.', target: '#btnSettings' },
];
const tour = { on: false, i: 0, el: null };
function startTour() {
  if (tour.on) return;
  openSettings(false);
  hideMenu();
  tour.on = true;
  tour.i = 0;
  tour.el = document.createElement('div');
  tour.el.id = 'tour';
  tour.el.innerHTML = '<div class="tour-hole"></div><div class="tour-card"></div>';
  document.body.append(tour.el);
  tour.el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tour]');
    if (!b) return;
    if (b.dataset.tour === 'next') tourGo(1); else if (b.dataset.tour === 'back') tourGo(-1); else endTour();
  });
  renderTour();
}
function tourGo(d) {
  if (tour.i + d >= TOUR.length) return endTour();
  tour.i = Math.max(0, tour.i + d);
  renderTour();
}
function endTour() {
  if (!tour.on) return;
  tour.on = false;
  const el = tour.el;
  el.classList.add('bye');
  setTimeout(() => el.remove(), 350);
  S.tutorialDone = true;
  invoke('update_manifest', { patch: { tutorial: false } }).catch(() => {}); // straight away, not waiting for the next save
  saveSettings();
  listEl.focus();
}
function renderTour() {
  if (!tour.on) return;
  const step = TOUR[tour.i], hole = tour.el.firstChild, card = tour.el.lastChild;
  const last = tour.i === TOUR.length - 1;
  const t = step.target && $(step.target);
  const W = innerWidth, H = innerHeight, pad = 6;
  let r = { left: W / 2, top: H / 2, width: 0, height: 0 };
  if (t) { const b = t.getBoundingClientRect(); r = { left: b.left - pad, top: b.top - pad, width: b.width + pad * 2, height: b.height + pad * 2 }; }
  hole.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;opacity:${t ? 1 : 0}`;
  card.innerHTML = `${tour.i === 0 ? '<svg class="tour-logo" viewBox="0 0 24 24"><use href="#i-folder"/></svg>' : ''}
    <div class="tour-step">${tour.i === 0 ? 'Quick tour' : `Step ${tour.i} of ${TOUR.length - 1}`}</div>
    <h3>${esc(step.title)}</h3><p>${esc(step.text)}</p>
    <div class="tour-dots">${TOUR.map((_, k) => `<i class="${k === tour.i ? 'on' : ''}"></i>`).join('')}</div>
    <div class="tour-acts"><button class="btn" data-tour="skip">${last ? 'Close' : 'Skip tour'}</button><span></span>
    ${tour.i ? '<button class="btn" data-tour="back">Back</button>' : ''}<button class="btn primary" data-tour="next">${last ? "Let's go!" : tour.i ? 'Next' : 'Show me'}</button></div>`;
  card.classList.remove('pop');
  void card.offsetWidth;
  card.classList.add('pop');
  const cw = card.offsetWidth, ch = card.offsetHeight, gap = 16;
  let x = (W - cw) / 2, y = (H - ch) / 2;
  if (t && !step.inside) {
    const below = r.top + r.height + gap, above = r.top - gap - ch, right = r.left + r.width + gap, left = r.left - gap - cw;
    if (r.height > H * 0.6 && right + cw <= W - 8) { x = right; y = Math.min(Math.max(8, r.top + 30), H - ch - 8); }
    else if (r.height > H * 0.6 && left >= 8) { x = left; y = Math.min(Math.max(8, r.top + 30), H - ch - 8); }
    else { y = below + ch <= H - 8 ? below : above >= 8 ? above : y; x = r.left + r.width / 2 - cw / 2; }
  }
  card.style.left = Math.min(Math.max(8, x), W - cw - 8) + 'px';
  card.style.top = Math.min(Math.max(8, y), H - ch - 8) + 'px';
}
window.addEventListener('resize', renderTour);
/** Shows the tour the first time the app is ever opened (after the opening animation). */
function maybeFirstRunTour() {
  if (S.tutorialDone || (window.__CF_DEEP__ && !state.fullSystem)) return;
  const wait = setInterval(() => { if (introEl.hidden) { clearInterval(wait); startTour(); } }, 150);
}

async function showFontPicker() {
  let fonts = [];
  try { fonts = await within(invoke('list_fonts'), 7000); } catch (e) { /* fall back below */ }
  if (!fonts.length) fonts = ['Segoe UI', 'Arial', 'Calibri', 'Consolas', 'Georgia', 'Tahoma', 'Times New Roman', 'Verdana'];
  const d = openModal(`<h3>Pick a font</h3><input type="text" id="fontQ" spellcheck="false" placeholder="Search ${fonts.length} installed fonts…">
    <div class="fontlist" id="fontList"></div>
    <div class="acts"><button class="btn" data-def>Use default</button><button class="btn primary" data-x>Done</button></div>`, () => { if (!$('#settings').hidden) buildSettings(); });
  const q = d.querySelector('#fontQ'), list = d.querySelector('#fontList');
  const render = () => {
    const f = q.value.trim().toLowerCase();
    list.innerHTML = fonts.filter((n) => !f || n.toLowerCase().includes(f)).map((n) => {
      const safe = esc(n.replace(/"/g, ''));
      return `<button data-f="${safe}"${n === S.font ? ' class="on"' : ''}><span style="font-family:&quot;${safe}&quot;">${safe}</span><small>${safe}</small></button>`;
    }).join('') || '<p style="padding:10px;margin:0">No font matches.</p>';
    const on = list.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'center' });
  };
  const choose = (name) => {
    S.font = name;
    applySettings();
    saveSettings();
    for (const b of list.querySelectorAll('button')) b.classList.toggle('on', b.dataset.f === name);
  };
  render();
  q.focus();
  q.oninput = render;
  q.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Escape') modalClose(); };
  list.onclick = (ev) => { const b = ev.target.closest('[data-f]'); if (b) choose(b.dataset.f); };
  d.querySelector('[data-def]').onclick = () => choose(DEFAULTS.font);
  d.querySelector('[data-x]').onclick = () => modalClose();
}

// ------------------------------------------------------------------ mods
function modFail(name, e) {
  state.modErr[name] = String(e && e.message ? e.message : e);
  if (!$('#settings').hidden) buildSettings();
}
function stopMod(name) {
  const rec = state.modRun[name];
  if (!rec) return;
  try { rec.cleanup && rec.cleanup(); } catch (e) { /* ignore */ }
  for (const el of rec.els) el.remove();
  delete state.modRun[name];
}
function applyMods() {
  for (const m of state.mods) {
    // Script mods are paused in deep system access: they would run with administrator power.
    const on = !!S.mods[m.name] && !m.error && !(state.deep && m.kind === 'js');
    if (m.kind === 'css') {
      let st = document.querySelector(`style[data-mod="${CSS.escape(m.name)}"]`);
      if (on && !st) {
        st = document.createElement('style');
        st.dataset.mod = m.name;
        document.head.append(st);
      }
      if (on) st.textContent = m.content;
      else if (st) st.remove();
    } else if (on && !state.modRun[m.name]) {
      const rec = { cleanup: null, els: [], nav: [] };
      const api = {
        toast: (t) => toast(String(t)),
        navigate: (p) => go(String(p)),
        currentPath: () => cur().path,
        onNavigate: (fn) => rec.nav.push(fn),
        addButton: (label, title, fn) => {
          const b = document.createElement('button');
          b.textContent = label;
          b.title = title || '';
          b.onclick = () => { try { fn(); } catch (e) { modFail(m.name, e); } };
          $('#modButtons').append(b);
          rec.els.push(b);
          return b;
        },
        statusItem: (text) => {
          const s = document.createElement('span');
          s.textContent = text;
          $('#statusRight').prepend(s);
          rec.els.push(s);
          return s;
        },
      };
      delete state.modErr[m.name];
      try {
        const out = new Function('api', m.content).call({}, api);
        if (typeof out === 'function') rec.cleanup = out;
        state.modRun[m.name] = rec;
      } catch (e) {
        for (const el of rec.els) el.remove();
        state.modErr[m.name] = String(e && e.message ? e.message : e);
      }
    } else if (!on && state.modRun[m.name]) stopMod(m.name);
  }
  for (const name of Object.keys(state.modRun)) if (!state.mods.some((m) => m.name === name)) stopMod(name);
  for (const st of document.querySelectorAll('style[data-mod]')) if (!state.mods.some((m) => m.name === st.dataset.mod)) st.remove();
}
async function loadMods() {
  try {
    state.mods = await within(invoke('list_mods'), 6000);
  } catch (e) {
    state.mods = [];
  }
  for (const name of Object.keys(state.modRun)) stopMod(name); // re-run with fresh content
  applyMods();
  measure();
  refreshList(true);
  if (!$('#settings').hidden) buildSettings();
}
function fireNav(path) {
  for (const name in state.modRun) for (const fn of state.modRun[name].nav) { try { fn(path); } catch (e) { modFail(name, e); } }
}

// ------------------------------------------------------------------ tabs & navigation
function newTab(path = HOME, activate = true) {
  const tab = { id: state.tabSeq++, path: HOME, hist: [], hi: -1, entries: [], view: [], sel: new Set(), anchor: null, focus: -1,
    loading: false, error: null, note: null, stopped: false, reqId: 0, filter: '', search: null, t0: 0, last: 0, ms: null, hiddenCount: 0, selectAfter: null };
  state.tabs.push(tab);
  if (activate) state.active = state.tabs.length - 1;
  go(path, tab);
  return tab;
}
function closeTab(i) {
  const tab = state.tabs[i];
  if (!tab) return;
  if (tab.reqId) invoke('cancel', { reqId: tab.reqId });
  if (state.tabs.length === 1) { T.window.getCurrentWindow().close(); return; }
  state.tabs.splice(i, 1);
  if (state.active >= i && state.active > 0) state.active--;
  switchTab(state.active);
}
function switchTab(i) {
  state.active = Math.max(0, Math.min(i, state.tabs.length - 1));
  $('#filter').value = cur().filter;
  syncTypeFilter();
  renderAll();
  saveSettings();
}
function go(path, tab = cur(), opt = {}) {
  path = normPath(path);
  if (opt.select === undefined && tab.path !== HOME && parentOf(tab.path) === path) opt.select = baseName(tab.path);
  if (opt.hist !== false) {
    tab.hist.length = tab.hi + 1;
    if (tab.hist[tab.hi] !== path) tab.hist.push(path);
    tab.hi = tab.hist.length - 1;
  }
  tab.path = path;
  tab.search = null;
  tab.filter = '';
  tab.selectAfter = opt.select || null;
  if (tab === cur()) { $('#filter').value = ''; syncTypeFilter(); }
  load(tab);
  fireNav(path);
  saveSettings();
}
const goBack = () => { const t = cur(); if (t.hi > 0) { t.hi--; go(t.hist[t.hi], t, { hist: false }); } };
const goFwd = () => { const t = cur(); if (t.hi < t.hist.length - 1) { t.hi++; go(t.hist[t.hi], t, { hist: false }); } };
const goUp = () => { const t = cur(); if (t.path !== HOME) go(parentOf(t.path)); };

function homeEntries() {
  const h = state.home;
  if (!h) return [];
  const kinds = { fixed: 'Local Disk', removable: 'Removable Drive', network: 'Network Drive', cd: 'CD/DVD Drive', ram: 'RAM Disk', unknown: 'Drive' };
  const out = h.drives.map((d) => ({ n: `${d.label || kinds[d.kind]} (${d.path.slice(0, 2)})`, d: true, s: 0, m: 0, a: 0, p: d.path, kind: 'drive', driveKind: kinds[d.kind], drive: d }));
  for (const p of h.places) out.push({ n: p.name, d: true, s: 0, m: 0, a: 0, p: p.path, kind: 'place' });
  for (const d of deepPlaces()) out.push({ n: d.name, d: true, s: 0, m: 0, a: 0, p: d.path, kind: d.vol ? 'drive' : 'place', driveKind: d.type, drive: d.vol || { total: 0, free: 0 }, deepType: d.type });
  return out;
}
/** Extra locations that only exist in deep system access: hidden volumes, Linux files, system folders. */
function deepPlaces() {
  const di = state.deepInfo;
  if (!state.deep || !di) return [];
  const out = [];
  for (const v of di.volumes) if (!v.mounts.some((m) => /^[A-Z]:\\$/i.test(m))) out.push({ name: `${volName(v)} (no drive letter)`, path: v.path, vol: v, type: 'Hidden volume', sym: 'drive' });
  for (const l of di.linux) out.push({ name: `Linux files (${l})`, path: `\\\\wsl.localhost\\${l}`, type: 'Linux file system', sym: 'code' });
  for (const f of di.folders) out.push({ name: f.name, path: f.path, type: 'System folder', sym: 'folder' });
  return out;
}
async function loadDeep() {
  try {
    state.deepInfo = await within(invoke('deep_info'), 12000);
    state.deep = !!state.deepInfo.elevated;
  } catch (e) { state.deep = false; }
  // The full system edition is always deep: it shows no red warning bar (deep browsing still works).
  document.body.classList.toggle('deep', state.deep && !state.fullSystem);
  if (state.deep) {
    if (!state.fullSystem) {
      const extra = (state.deepInfo.rights || []).includes('read') ? ', including folders locked to administrators' : '';
      $('#deepbar').innerHTML = `<span>⚠ DEEP SYSTEM ACCESS is on - Claude File is running as administrator and shows everything${extra}. Changes here can break Windows.</span><button class="btn" id="deepOff">Leave deep access</button>`;
      $('#deepOff').onclick = leaveDeep;
    }
    applyMods();
    renderAll();
    for (const t of state.tabs) if (t.path === HOME && !t.search) { t.entries = homeEntries(); if (t === cur()) viewChanged(t); }
  }
  if (!$('#settings').hidden) buildSettings();
}
async function leaveDeep() {
  try {
    await invoke('save_settings', { json: settingsJson() });
    // otherwise "keep deep access on" would bring it straight back; the full system edition only skips the next start
    await invoke('update_manifest', { patch: state.fullSystem ? { skipDeepOnce: true } : { deepAccess: false } });
    await invoke('leave_deep');
    await invoke('exit_app');
  } catch (e) { fail(e); }
}
async function enterDeep() {
  const steps = [
    ['Deep system access - warning 1 of 3', 'THIS IS DANGEROUS. Deep system access gives Claude File administrator power over this whole PC - like a root file explorer on Android. Nothing is protected from you any more.'],
    ['Warning 2 of 3 - you can break Windows', 'You will be able to open, change and delete the files Windows needs to start, including hidden drives outside the normal Windows area (boot and recovery volumes) and the Linux system files. One wrong delete or rename can stop this PC from starting. There may be NO undo and NO Recycle Bin.'],
    ['LAST WARNING - 3 of 3', 'Only continue if you know exactly what you are doing. If you are not sure, press No. Windows will now ask for administrator permission and Claude File will restart in deep mode. Turn on deep system access?'],
  ];
  for (const [title, msg] of steps) if (!(await confirmDlg(title, msg, 'Yes', true, 'No', 3))) return;
  const t = toast('Waiting for Windows administrator permission…', { sticky: true });
  try {
    await invoke('save_settings', { json: settingsJson() });
    // With "Keep deep system access on", the manifest remembers it for every later start.
    await invoke('update_manifest', { patch: { deepAccess: !!S.keepDeep, settings: { ...manifestOnOff() } } });
    await invoke('relaunch_admin');
    await invoke('exit_app');
  } catch (e) {
    invoke('update_manifest', { patch: { deepAccess: false } }).catch(() => {});
    t.close();
    toast(`${e} Deep system access stays off.`, { err: true });
  }
}
async function loadHome() {
  try {
    state.home = await within(invoke('home_info'), 5000);
  } catch (e) { /* keep the old one */ }
  renderSidebar();
  for (const t of state.tabs) if (t.path === HOME && !t.search) { t.entries = homeEntries(); t.loading = false; if (t === cur()) viewChanged(t); }
}

/** Start (or restart) loading a tab. `soft` = refresh in place without clearing what's on screen. */
function load(tab, soft = false) {
  if (tab.reqId) invoke('cancel', { reqId: tab.reqId });
  const id = (tab.reqId = state.reqSeq++);
  const active = () => tab.reqId === id;
  if (!soft) {
    tab.entries = [];
    tab.sel.clear();
    tab.focus = -1;
    tab.anchor = null;
    tab.error = null;
    tab.note = null;
    tab.stopped = false;
    tab.ms = null;
    tab.loading = true;
    tab.t0 = tab.last = performance.now();
    if (tab === cur()) { $('#list').scrollTop = 0; viewChanged(tab); renderChrome(); }
  }
  if (tab.path === HOME && !tab.search) {
    tab.entries = homeEntries();
    tab.loading = !state.home;
    tab.ms = 0;
    if (tab === cur()) viewChanged(tab);
    loadHome();
    return;
  }
  const acc = [];
  const ch = new Channel();
  ch.onmessage = (m) => {
    if (!active()) return;
    tab.last = performance.now();
    if (soft) {
      for (const e of m.entries) acc.push(e);
      if (m.done && !m.error) { tab.entries = acc; tab.ms = m.ms; tab.loading = false; if (tab === cur()) viewChanged(tab); }
      return;
    }
    for (const e of m.entries) tab.entries.push(e);
    if (m.error) { if (tab.search) tab.note = m.error; else tab.error = m.error; }
    if (m.done) {
      tab.loading = false;
      tab.ms = m.ms;
      if (tab.selectAfter) {
        const want = tab.selectAfter.toLowerCase();
        const hit = tab.entries.find((e) => e.n.toLowerCase() === want);
        if (hit) tab.sel.add(keyOf(hit));
        tab.selectAfter = null;
        tab.scrollToSel = true;
      }
      if (tab === cur()) { viewChanged(tab); renderChrome(); } else renderTabs();
    } else if (tab === cur()) scheduleView();
  };
  const p = tab.search
    ? invoke('search_dir', { path: tab.path, query: tab.search, reqId: id, onEvent: ch })
    : invoke('list_dir', { path: tab.path, reqId: id, onEvent: ch });
  p.catch((e) => {
    if (!active() || soft) return;
    tab.loading = false;
    tab.error = String(e);
    if (tab === cur()) { viewChanged(tab); renderChrome(); }
  });
}
function stopLoading(tab, reason) {
  if (!tab.loading) return;
  invoke('cancel', { reqId: tab.reqId });
  tab.reqId = 0;
  tab.loading = false;
  tab.stopped = true;
  if (reason) tab.error = reason;
  if (tab === cur()) { viewChanged(tab); renderChrome(); } else renderTabs();
}
// Watchdog: no folder is ever allowed to spin forever.
setInterval(() => {
  const now = performance.now();
  for (const tab of state.tabs) {
    if (tab.loading && now - tab.last > 30000 && !(tab.path === HOME && !tab.search)) {
      stopLoading(tab, "This folder didn't answer for 30 seconds, so loading was stopped. That usually means OneDrive or a network drive is busy. Nothing is frozen - you can try again or go somewhere else.");
    }
  }
  if (cur() && cur().loading) renderBanner();
}, 500);

let lastSoft = 0;
function softRefresh(tab = cur()) {
  if (!tab || tab.loading || tab.search || tab.error) return;
  load(tab, true);
}
window.addEventListener('focus', () => {
  const now = Date.now();
  if (now - lastSoft > 2000) { lastSoft = now; softRefresh(); }
});

// ------------------------------------------------------------------ view (filter + sort)
/** "*.exe", ".py" or "ext:png" -> "exe"/"py"/"png" (show only that file type); anything else -> null. */
function extQuery(q) {
  const m = /^\s*(?:\*\.|ext:|\.)([a-z0-9]+)\s*$/i.exec(q || '');
  return m ? m[1].toLowerCase() : null;
}
function computeView(tab) {
  const f = tab.search ? '' : tab.filter.toLowerCase();
  const onlyExt = extQuery(f);
  let hidden = 0;
  let arr = [];
  const showH = S.showHidden;
  for (const e of tab.entries) {
    if (!state.deep && (isSys(e) ? !S.showSystem : !showH && e.a & HIDDEN)) { hidden++; continue; }
    if (onlyExt) { if (e.d || extOf(e.n) !== onlyExt) continue; }
    else if (f && !e.n.toLowerCase().includes(f)) continue;
    arr.push(e);
  }
  tab.hiddenCount = hidden;
  if (tab.path !== HOME || tab.search) {
    const { key, dir } = S.sort;
    const ff = S.foldersFirst;
    const by = key === 'size' ? (a, b) => a.s - b.s || collator.compare(a.n, b.n)
      : key === 'date' ? (a, b) => a.m - b.m || collator.compare(a.n, b.n)
      : key === 'type' ? (a, b) => collator.compare(extOf(a.n), extOf(b.n)) || collator.compare(a.n, b.n)
      : (a, b) => collator.compare(a.n, b.n);
    arr.sort((a, b) => (ff && a.d !== b.d ? (a.d ? -1 : 1) : dir * by(a, b)));
  }
  tab.view = arr;
  tab.focus = -1;
  if (tab.sel.size) {
    const i = arr.findIndex((e) => tab.sel.has(keyOf(e)));
    tab.focus = i;
    if (tab.anchor === null || tab.anchor >= arr.length) tab.anchor = i < 0 ? null : i;
  }
}
let viewTimer = 0, viewLast = 0;
function scheduleView() {
  if (viewTimer) return;
  const wait = Math.max(0, 140 - (performance.now() - viewLast));
  viewTimer = setTimeout(() => { viewTimer = 0; viewChanged(cur()); }, wait);
}
function viewChanged(tab) {
  if (tab !== cur()) return;
  viewLast = performance.now();
  computeView(tab);
  refreshList(true);
  if (tab.scrollToSel && tab.focus >= 0) { tab.scrollToSel = false; scrollToIndex(tab.focus); }
  renderStatus();
  renderBanner();
  schedulePreview();
}

// ------------------------------------------------------------------ virtual list
const listEl = $('#list'), spacer = $('#spacer');
const els = new Map();
let M = { cols: 1, cw: 0, ch: 30 };
function metrics() {
  const W = listEl.clientWidth;
  if (S.view === 'grid') {
    const cw = S.iconSize + 40, ch = S.iconSize + 56;
    const cols = Math.max(1, Math.floor(W / cw));
    return { cols, cw: Math.floor(W / cols), ch };
  }
  if (S.view === 'list') {
    const cols = Math.max(1, Math.floor(W / 280));
    return { cols, cw: Math.floor(W / cols), ch: rowH };
  }
  return { cols: 1, cw: W, ch: rowH };
}
function refreshList(reset) {
  const tab = cur();
  if (!tab) return;
  M = metrics();
  spacer.style.height = Math.ceil(tab.view.length / M.cols) * M.ch + 'px';
  if (reset) { for (const el of els.values()) el.remove(); els.clear(); }
  renderWindow();
  renderEmpty();
}
function iconHtml(e, full, thumb) {
  const c = S.icons;
  const custom = c.paths[full.toLowerCase()] || (e.d ? c.folder : c.ext[extOf(e.n)]);
  if (custom) return `<img src="${ICON_URL}${encodeURIComponent(custom)}" draggable="false" data-fb="${kindOf(e)}">`;
  const kind = kindOf(e);
  if (thumb && S.thumbnails && !e.d && THUMBABLE.has(extOf(e.n)) && !(e.a & CLOUD) && e.s > 0 && e.s < 24 * 1024 * 1024)
    return `<img class="thumb" decoding="async" draggable="false" data-fb="image" src="${THUMB_URL}${encodeURIComponent(full)}">`;
  return svg(kind);
}
/** Any picture that fails or takes too long is swapped for the normal icon. */
function armImages(root) {
  for (const im of root.querySelectorAll('img[data-fb]')) {
    let dead = false;
    const fb = () => { if (dead) return; dead = true; clearTimeout(t); if (im.isConnected) im.outerHTML = svg(im.dataset.fb); };
    const t = setTimeout(() => { if (!im.complete || !im.naturalWidth) fb(); }, 6000);
    im.onerror = fb;
    im.onload = () => clearTimeout(t);
  }
}
function makeItem(tab, i) {
  const e = tab.view[i];
  const full = fullPath(tab, e);
  const el = document.createElement('div');
  const k = keyOf(e);
  el.className = 'item' + (tab.sel.has(k) ? ' sel' : '') + (i === tab.focus ? ' focus' : '') + (isSys(e) ? ' sys' : e.a & HIDDEN ? ' hid' : '') + (i & 1 ? ' odd' : '') +
    (state.clip && state.clip.cut && state.clip.set.has(full.toLowerCase()) ? ' cut' : '');
  el.dataset.i = i;
  const row = Math.floor(i / M.cols), col = i % M.cols;
  el.style.transform = `translate(${col * M.cw}px,${row * M.ch}px)`;
  el.style.width = M.cw + 'px';
  el.style.height = M.ch + 'px';
  const cloud = e.a & CLOUD ? '<svg class="cl"><use href="#i-cloud"/></svg>' : '';
  const name = esc(displayName(e)) + (isSys(e) && S.view !== 'grid' ? '<i class="systag">system</i>' : '');
  if (S.view === 'details') {
    const sub = tab.search ? `<span class="sub">${esc(parentOf(full))}</span>` : '';
    const size = e.kind === 'drive' ? (e.drive.total ? `${fmtSize(e.drive.free)} free of ${fmtSize(e.drive.total)}` : '') : e.d ? '' : fmtSize(e.s);
    el.innerHTML = `<div class="c0"><span class="ic">${iconHtml(e, full, false)}${cloud}</span><span class="nm">${name}</span>${sub}</div><div class="c">${fmtDate(e.m)}</div><div class="c">${esc(typeName(e))}</div><div class="c r">${size}</div>`;
  } else if (S.view === 'list') {
    el.innerHTML = `<span class="ic">${iconHtml(e, full, false)}${cloud}</span><span class="nm">${name}</span>`;
  } else {
    el.innerHTML = `<span class="ic" style="width:${S.iconSize}px;height:${S.iconSize}px">${iconHtml(e, full, true)}${cloud}</span><span class="nm">${name}</span>`;
  }
  el.title = e.n;
  armImages(el);
  return el;
}
function renderWindow() {
  const tab = cur();
  if (!tab) return;
  const n = tab.view.length;
  const top = listEl.scrollTop, H = listEl.clientHeight || 600;
  const firstRow = Math.max(0, Math.floor(top / M.ch) - 4);
  const lastRow = Math.ceil((top + H) / M.ch) + 4;
  const from = firstRow * M.cols, to = Math.min(n, (lastRow + 1) * M.cols);
  for (const [i, el] of els) if (i < from || i >= to) { el.remove(); els.delete(i); }
  const frag = document.createDocumentFragment();
  for (let i = from; i < to; i++) if (!els.has(i)) { const el = makeItem(tab, i); els.set(i, el); frag.append(el); }
  listEl.append(frag);
}
let scrollRaf = 0;
listEl.addEventListener('scroll', () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; renderWindow(); }); }, { passive: true });
new ResizeObserver(() => { const m = metrics(); if (m.cols !== M.cols || m.cw !== M.cw) refreshList(true); else renderWindow(); }).observe(listEl);

function syncSel() {
  const tab = cur();
  for (const [i, el] of els) {
    const e = tab.view[i];
    if (!e) continue;
    el.classList.toggle('sel', tab.sel.has(keyOf(e)));
    el.classList.toggle('focus', i === tab.focus);
  }
}
function scrollToIndex(i) {
  const row = Math.floor(i / M.cols), y = row * M.ch;
  if (y < listEl.scrollTop) listEl.scrollTop = y;
  else if (y + M.ch > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = y + M.ch - listEl.clientHeight;
  renderWindow();
}
function selectIndex(i, mode) {
  const tab = cur(), v = tab.view;
  if (i < 0 || i >= v.length) return;
  if (mode === 'toggle') {
    const k = keyOf(v[i]);
    tab.sel.has(k) ? tab.sel.delete(k) : tab.sel.add(k);
    tab.anchor = i;
  } else if (mode === 'range') {
    const a = tab.anchor === null ? i : tab.anchor;
    tab.sel.clear();
    for (let j = Math.min(a, i); j <= Math.max(a, i); j++) tab.sel.add(keyOf(v[j]));
  } else {
    tab.sel.clear();
    tab.sel.add(keyOf(v[i]));
    tab.anchor = i;
  }
  tab.focus = i;
  scrollToIndex(i);
  syncSel();
  renderStatus();
  schedulePreview();
}
function clearSel() {
  const tab = cur();
  if (!tab.sel.size) return;
  tab.sel.clear();
  syncSel();
  renderStatus();
  schedulePreview();
}
const selected = (tab = cur()) => (tab.sel.size ? tab.view.filter((e) => tab.sel.has(keyOf(e))) : []);

// ------------------------------------------------------------------ chrome rendering
function renderAll() { renderChrome(); renderSidebar(); const t = cur(); if (t) viewChanged(t); }
function renderChrome() { renderTabs(); renderToolbar(); renderBanner(); renderColHead(); }
function tabTitle(t) { return t.search ? `Search: ${t.search}` : baseName(t.path); }
function renderTabs() {
  $('#tabs').innerHTML = state.tabs.map((t, i) =>
    `<div class="tab${i === state.active ? ' active' : ''}" data-tab="${i}" title="${esc(t.path === HOME ? 'This PC' : t.path)}">${t.loading ? '<i class="spin"></i>' : ''}<span class="tl">${esc(tabTitle(t))}</span><button class="tx" data-close="${i}" title="Close tab (Ctrl+W)"><svg><use href="#i-x"/></svg></button></div>`
  ).join('') + '<button id="tabAdd" title="New tab (Ctrl+T)"><svg><use href="#i-plus"/></svg></button>';
}
function crumbsFor(path) {
  const out = [{ label: 'This PC', path: HOME }];
  if (path === HOME) return out;
  const vr = volRootOf(path);
  if (vr) {
    out.push({ label: volLabel(vr), path: vr });
    let acc = vr;
    for (const seg of path.slice(vr.length).split('\\').filter(Boolean)) { acc = join(acc, seg); out.push({ label: seg, path: acc }); }
    return out;
  }
  if (path.startsWith('\\\\')) {
    const parts = path.slice(2).split('\\');
    let acc = '\\\\' + parts[0];
    for (let i = 1; i < parts.length; i++) { acc += '\\' + parts[i]; out.push({ label: i === 1 ? `\\\\${parts[0]}\\${parts[1]}` : parts[i], path: acc }); }
    return out;
  }
  const parts = path.split('\\').filter(Boolean);
  let acc = '';
  parts.forEach((p, i) => { acc = i === 0 ? p + '\\' : join(acc, p); out.push({ label: p, path: acc }); });
  return out;
}
function renderToolbar() {
  const t = cur();
  if (!t) return;
  $('#btnBack').disabled = t.hi <= 0;
  $('#btnFwd').disabled = t.hi >= t.hist.length - 1;
  $('#btnUp').disabled = t.path === HOME;
  $('#btnNewFolder').disabled = t.path === HOME || !!t.search;
  const c = $('#crumbs');
  c.innerHTML = crumbsFor(t.path).map((x) => `<span class="crumb" data-path="${esc(x.path)}">${esc(x.label)}</span>`).join('<span class="crumbsep">›</span>');
  c.scrollLeft = c.scrollWidth;
  $('#filterBox').classList.toggle('has', !!t.filter || !!t.search);
  $('#loadbar').classList.toggle('on', t.loading);
  for (const el of document.querySelectorAll('.sb-i')) el.classList.toggle('on', el.dataset.path === t.path);
}
function renderColHead() {
  const { key, dir } = S.sort;
  const arrow = (k) => (key === k ? (dir > 0 ? ' ▲' : ' ▼') : '');
  $('#colHead').innerHTML = `<div data-sort="name">Name${arrow('name')}</div><div data-sort="date">Date modified${arrow('date')}</div><div data-sort="type">Type${arrow('type')}</div><div class="r" data-sort="size">Size${arrow('size')}</div>`;
}
function renderBanner() {
  const t = cur(), b = $('#banner');
  if (!t) return;
  $('#loadbar').classList.toggle('on', t.loading);
  let html = '', err = false;
  const secs = Math.round((performance.now() - t.t0) / 1000);
  if (t.error) {
    err = true;
    html = `<span>${esc(t.error)}</span><button class="btn" data-b="retry">Try again</button>${t.path !== HOME ? '<button class="btn" data-b="up">Go up</button>' : ''}`;
  } else if (t.loading && performance.now() - t.t0 > 2000) {
    html = `<span>Still loading… ${numFmt.format(t.entries.length)} items so far (${secs}s). You can keep using the app or go elsewhere.</span><button class="btn" data-b="stop">Stop</button>`;
  } else if (t.stopped) {
    html = `<span>Loading stopped - showing the ${numFmt.format(t.entries.length)} items that had arrived.</span><button class="btn" data-b="retry">Load again</button>`;
  } else if (t.search) {
    html = `<span>${t.loading ? 'Searching' : 'Search results'} for “${esc(t.search)}” in ${esc(baseName(t.path))} and its subfolders${t.note ? ' - ' + esc(t.note) : ''}</span><button class="btn" data-b="${t.loading ? 'stop' : 'endsearch'}">${t.loading ? 'Stop' : 'Close search'}</button>`;
  }
  const sig = html + err;
  if (b.dataset.sig !== sig) { b.dataset.sig = sig; b.innerHTML = html; b.className = (html ? 'on' : '') + (err ? ' err' : ''); }
}
function renderEmpty() {
  const t = cur();
  let msg = '';
  if (!t.view.length && !t.error) {
    if (t.loading) msg = t.search ? 'Searching…' : 'Loading…';
    else if (t.search) msg = 'Nothing found.';
    else if (t.filter) msg = `Nothing here matches “${t.filter}”. Press Enter to search subfolders.`;
    else if (t.hiddenCount) msg = `Only hidden items here (${t.hiddenCount}). Turn on "Show hidden files" in Settings to see them.`;
    else msg = 'This folder is empty.';
  }
  $('#empty').textContent = msg;
}
function renderStatus() {
  const t = cur();
  if (!t) return;
  const sel = selected(t);
  let s = `${numFmt.format(t.view.length)} item${t.view.length === 1 ? '' : 's'}`;
  if (t.filter && !t.search) s += ` (filtered from ${numFmt.format(t.entries.length - t.hiddenCount)})`;
  if (t.hiddenCount) s += ` · ${t.hiddenCount} hidden`;
  if (sel.length) {
    const bytes = sel.reduce((a, e) => a + (e.d ? 0 : e.s), 0);
    s += ` · ${numFmt.format(sel.length)} selected` + (sel.some((e) => !e.d) ? ` (${fmtSize(bytes)})` : '');
  }
  if (state.clip) s += ` · ${state.clip.paths.length} ready to paste (${state.clip.cut ? 'move' : 'copy'})`;
  $('#statusText').textContent = s;
  $('#statusLoad').textContent = t.loading ? 'Loading…' : t.ms !== null && t.path !== HOME ? `Loaded in ${t.ms} ms` : '';
}
function sideIcon(path, sym) {
  const custom = S.icons.paths[path.toLowerCase()];
  return custom ? `<img src="${ICON_URL}${encodeURIComponent(custom)}" data-fb="folder">` : `<svg><use href="#i-${sym}"/></svg>`;
}
function renderSidebar() {
  const h = state.home;
  const sym = { desktop: 'exe', downloads: 'archive', documents: 'doc', pictures: 'image', music: 'audio', videos: 'video', cloud: 'cloud', user: 'user' };
  let html = `<div class="sb-h">Quick access</div><div class="sb-i" data-path="${HOME}"><svg><use href="#i-home"/></svg><span>This PC</span></div>`;
  if (h) for (const p of h.places) html += `<div class="sb-i" data-path="${esc(p.path)}" title="${esc(p.path)}">${sideIcon(p.path, sym[p.kind] || 'folder')}<span>${esc(p.name)}</span></div>`;
  if (S.pinned.length) {
    html += '<div class="sb-h">Pinned</div>';
    S.pinned.forEach((p, i) => { html += `<div class="sb-i" data-path="${esc(p)}" data-pin="${i}" title="${esc(p)}">${sideIcon(p, 'pin')}<span>${esc(baseName(p))}</span></div>`; });
  }
  html += '<div class="sb-h">Drives</div>';
  if (h) for (const d of h.drives) {
    html += `<div class="sb-i" data-path="${esc(d.path)}">${sideIcon(d.path, 'drive')}<span>${esc(d.label || 'Drive')} (${d.path.slice(0, 2)})</span>${d.total ? `<small>${fmtSize(d.free)} free</small>` : ''}</div>`;
    if (d.total) html += `<div class="sb-bar"><i style="width:${(100 * (d.total - d.free) / d.total).toFixed(1)}%"></i></div>`;
  }
  const deep = deepPlaces();
  if (deep.length) {
    html += '<div class="sb-h deep-h">⚠ Deep system</div>';
    for (const d of deep) html += `<div class="sb-i deep-i" data-path="${esc(d.path)}" title="${esc(d.type)}: ${esc(d.path)}"><svg><use href="#i-${d.sym}"/></svg><span>${esc(d.name)}</span></div>`;
  }
  const sb = $('#sidebar');
  sb.innerHTML = html;
  armImages(sb);
  const t = cur();
  if (t) for (const el of sb.querySelectorAll('.sb-i')) el.classList.toggle('on', el.dataset.path === t.path);
}

// ------------------------------------------------------------------ preview pane
let prevToken = 0;
const schedulePreview = debounce(renderPreview, 70);
function renderPreview() {
  if (!S.preview) return;
  const tab = cur(), box = $('#preview'), sel = selected(tab);
  const token = ++prevToken;
  if (sel.length !== 1) {
    box.innerHTML = `<div class="hint">${sel.length ? numFmt.format(sel.length) + ' items selected' : 'Select an item to see its details'}</div>`;
    return;
  }
  const e = sel[0], full = fullPath(tab, e), x = extOf(e.n);
  const rows = [['Type', typeName(e)]];
  if (!e.d) rows.push(['Size', fmtSize(e.s)]);
  if (e.m) rows.push(['Modified', fmtDate(e.m)]);
  if (e.a & CLOUD) rows.push(['Status', 'Online-only (not downloaded)']);
  rows.push(['Location', e.kind ? full : parentOf(full)]);
  box.innerHTML = `<div class="big">${iconHtml(e, full, true)}</div><h3>${esc(e.n)}</h3><dl>${rows.map((r) => `<dt>${r[0]}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl><div id="pvText"></div>`;
  armImages(box);
  if (!e.d && TEXTY.has(x) && e.s > 0 && !(e.a & CLOUD)) {
    within(invoke('read_preview', { path: full }), 3500).then((r) => {
      if (token !== prevToken) return;
      const pre = document.createElement('pre');
      pre.textContent = r.text.replace(/^﻿/, '') +(r.truncated ? '\n…' : '');
      $('#pvText').append(pre);
    }).catch(() => {});
  }
}

// ------------------------------------------------------------------ actions
async function openEntry(e, tab = cur(), inNewTab = false) {
  const full = fullPath(tab, e);
  if (e.d) return inNewTab ? newTab(full, true) : go(full, tab);
  const x = extOf(e.n);
  if (x === 'py' || x === 'pyw') return runProgram(full, 'terminal'); // .jar is only run from the menu (many are game mods, not programs)
  if (S.linux && LINUX_OPEN.has(x)) return runProgram(full, 'linux');
  if (RUN_DIRECT.has(x)) return runProgram(full, 'direct');
  try { await invoke('open_path', { path: full }); } catch (err) { fail(err); }
}
const canWrite = (t = cur()) => t.path !== HOME && !t.search;
async function doNewFolder() {
  const tab = cur();
  if (!canWrite(tab)) return;
  const name = await ask('New folder', 'New folder', 'Create');
  if (name === null) return;
  try {
    const made = await invoke('new_folder', { dir: tab.path, name });
    tab.selectAfter = made;
    load(tab);
  } catch (e) { fail(e); }
}
async function doRename() {
  const tab = cur(), sel = selected(tab);
  if (sel.length !== 1 || sel[0].kind) return;
  const e = sel[0];
  const name = await ask('Rename', e.n, 'Rename');
  if (name === null || name === e.n) return;
  try {
    await invoke('rename_path', { from: fullPath(tab, e), toName: name });
    tab.selectAfter = name.trim();
    load(tab);
  } catch (err) { fail(err); }
}
async function doDelete(shift) {
  const tab = cur(), sel = selected(tab).filter((e) => !e.kind);
  if (!sel.length) return;
  const permanent = !!shift && S.allowPermanentDelete;
  const what = sel.length === 1 ? `“${sel[0].n}”` : `${sel.length} items`;
  const sys = sel.filter(isSys);
  if (sys.length && !(await confirmDlg('This is a system file', `${sys.length === 1 ? `“${sys[0].n}” is a` : `${sys.length} of these are`} secret system file${sys.length === 1 ? '' : 's'} that Windows uses. Deleting ${sys.length === 1 ? 'it' : 'them'} can break things. Really delete?`, 'Yes, delete', true, 'No'))) return;
  if (permanent) {
    if (!(await confirmDlg('Delete forever?', `${what} will be permanently deleted. This can't be undone.`, 'Delete forever', true))) return;
  } else if (S.confirmDelete) {
    if (!(await confirmDlg('Move to Recycle Bin?', `${what} will be moved to the Recycle Bin. You can restore it from there.`, 'Move to Recycle Bin'))) return;
  }
  const t = toast(permanent ? 'Deleting…' : 'Moving to the Recycle Bin…', { sticky: true });
  try {
    await invoke('delete_paths', { paths: sel.map((e) => fullPath(tab, e)), permanent });
    t.close();
    tab.sel.clear();
    tab.search ? load(tab) : softRefresh(tab);
  } catch (e) { t.close(); fail(e); softRefresh(tab); }
}
function doCopy(cut) {
  const tab = cur(), sel = selected(tab).filter((e) => !e.kind);
  if (!sel.length) return;
  const paths = sel.map((e) => fullPath(tab, e));
  state.clip = { paths, cut, set: new Set(paths.map((p) => p.toLowerCase())) };
  refreshList(true);
  renderStatus();
}
function doPaste(destPath) {
  const tab = cur();
  const dest = destPath || tab.path;
  if (!state.clip || dest === HOME || (!destPath && !canWrite(tab))) return;
  const { paths, cut } = state.clip;
  const id = state.reqSeq++;
  const verb = cut ? 'Moving' : 'Copying';
  const t = toast(`${verb} ${paths.length} item${paths.length === 1 ? '' : 's'}…`, { sticky: true, action: 'Cancel', onAction: () => invoke('cancel', { reqId: id }) });
  const ch = new Channel();
  ch.onmessage = (m) => {
    if (!m.finished) return t.set(`${verb}… ${numFmt.format(m.count)} files done (${m.current})`);
    t.close();
    if (m.error) fail(m.error); else toast(`${cut ? 'Moved' : 'Copied'} ${numFmt.format(m.count)} file${m.count === 1 ? '' : 's'}.`);
    if (cut) state.clip = null;
    for (const x of state.tabs) softRefresh(x);
    renderStatus();
  };
  invoke('paste', { paths, dest, mv: cut, reqId: id, onEvent: ch }).catch((e) => { t.close(); fail(e); });
}
function copyText(text) {
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Path copied.'), () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Path copied.');
  });
}
function selectAll() {
  const tab = cur();
  tab.sel = new Set(tab.view.map(keyOf));
  syncSel();
  renderStatus();
  schedulePreview();
}
function setView(v) { S.view = v; applySettings(); saveSettings(); }
function setSort(key) {
  if (S.sort.key === key) S.sort.dir = -S.sort.dir; else S.sort = { key, dir: key === 'name' || key === 'type' ? 1 : -1 };
  renderColHead();
  viewChanged(cur());
  saveSettings();
}
async function showProps(tab, list) {
  const attrNames = (a) => [a & READONLY && 'Read-only', a & HIDDEN && 'Hidden', a & CLOUD && 'Online-only', a & PINNED && 'Always kept on this device'].filter(Boolean).join(', ') || 'Normal';
  let sizeReq = 0;
  const stopSize = () => { if (sizeReq) invoke('cancel', { reqId: sizeReq }); };
  if (list.length !== 1) {
    const files = list.filter((e) => !e.d), bytes = files.reduce((a, e) => a + e.s, 0);
    const d = openModal(`<h3>${list.length} items</h3><dl><dt>Files</dt><dd>${files.length} (${fmtSize(bytes)})</dd><dt>Folders</dt><dd>${list.length - files.length}</dd><dt>Location</dt><dd>${esc(tab.path)}</dd></dl><div class="acts"><button class="btn primary" data-x>Close</button></div>`);
    d.querySelector('[data-x]').onclick = () => modalClose();
    return;
  }
  const e = list[0], full = e.self ? tab.path : fullPath(tab, e);
  const d = openModal(`<h3>${esc(e.n)}</h3><dl>
    <dt>Type</dt><dd>${esc(typeName(e))}</dd>
    <dt>Location</dt><dd>${esc(e.kind ? full : parentOf(full))}</dd>
    <dt>Size</dt><dd id="pSize">${e.d ? 'Working it out…' : `${fmtSize(e.s)} (${numFmt.format(e.s)} bytes)`}</dd>
    ${e.d ? '<dt>Contains</dt><dd id="pCount">…</dd>' : ''}
    <dt>Created</dt><dd id="pC">…</dd><dt>Modified</dt><dd id="pM">${fmtDate(e.m) || '…'}</dd><dt>Opened</dt><dd id="pA">…</dd>
    <dt>Attributes</dt><dd id="pAttr">${attrNames(e.a)}</dd></dl>
    <div class="acts"><button class="btn" data-copy>Copy path</button><button class="btn primary" data-x>Close</button></div>`, stopSize);
  d.querySelector('[data-x]').onclick = () => modalClose();
  d.querySelector('[data-copy]').onclick = () => copyText(full);
  const set = (id, v) => { const x = d.querySelector(id); if (x) x.textContent = v; };
  within(invoke('stat_path', { path: full }), 4500).then((p) => {
    set('#pC', fmtDate(p.created) || '-'); set('#pM', fmtDate(p.modified) || '-'); set('#pA', fmtDate(p.accessed) || '-'); set('#pAttr', attrNames(p.attrs));
  }).catch(() => { set('#pC', 'Not available'); set('#pA', 'Not available'); });
  if (e.d) {
    sizeReq = state.reqSeq++;
    const ch = new Channel();
    ch.onmessage = (m) => {
      set('#pSize', (m.partial ? 'More than ' : '') + fmtSize(m.bytes) + (m.done ? (m.partial ? ' (stopped counting after 20 seconds)' : '') : ' … counting'));
      set('#pCount', `${numFmt.format(m.files)} files, ${numFmt.format(m.folders)} folders`);
    };
    invoke('dir_size', { path: full, reqId: sizeReq, onEvent: ch }).catch(() => set('#pSize', 'Not available'));
  }
}
function propsForSelection() {
  const tab = cur(), sel = selected(tab);
  if (sel.length) showProps(tab, sel);
  else if (tab.path !== HOME) showProps(tab, [{ n: baseName(tab.path), d: true, s: 0, m: 0, a: 0, self: true }]);
}
const EXTRACTABLE = new Set('zip rar 7z tar gz tgz bz2 tbz2 xz txz zst cab iso jar'.split(' '));
async function showExtract(tab, e) {
  const src = fullPath(tab, e);
  let tools = { winrar: null, sevenzip: null };
  try { tools = await within(invoke('find_extractors'), 3500); } catch (err) { /* built-in only */ }
  const opt = S.extract;
  const tool0 = opt.tool === 'winrar' && tools.winrar ? 'winrar' : opt.tool === '7zip' && tools.sevenzip ? '7zip' : '';
  const i = e.n.lastIndexOf('.');
  const defDest = join(parentOf(src), (i > 0 ? e.n.slice(0, i) : e.n + ' extracted').replace(/\.tar$/i, ''));
  const chk = (id, label, on, ok, note) => `<label class="chk${ok ? '' : ' off'}"><input type="checkbox" id="${id}"${on ? ' checked' : ''}${ok ? '' : ' disabled'}><span>${label}${note ? `<small>${note}</small>` : ''}</span></label>`;
  const d = openModal(`<h3>Extract folder</h3>
    <p>“${esc(e.n)}” will be extracted to this folder:</p>
    <input type="text" id="exDest" spellcheck="false">
    <div class="chks">
      ${chk('exShow', 'Show extracted files when complete', opt.show, true)}
      ${chk('exRar', 'Use WinRAR', tool0 === 'winrar', !!tools.winrar, tools.winrar ? '' : 'Not installed on this PC')}
      ${chk('exZip', 'Use 7-Zip', tool0 === '7zip', !!tools.sevenzip, tools.sevenzip ? '' : 'Not installed on this PC')}
    </div>
    <p class="exNote">With neither box checked, the extractor built into Windows is used.</p>
    <div class="acts"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Extract</button></div>`);
  const q = (s) => d.querySelector(s);
  const dest = q('#exDest'), rar = q('#exRar'), zip = q('#exZip');
  dest.value = defDest;
  dest.focus();
  dest.select();
  rar.onchange = () => { if (rar.checked) zip.checked = false; };
  zip.onchange = () => { if (zip.checked) rar.checked = false; };
  const start = () => {
    const to = normPath(dest.value);
    if (!to || to === HOME || !/^([a-zA-Z]:\\|\\\\)/.test(to)) { toast('Type a full folder path, for example C:\\Users\\you\\Desktop\\New folder.', { err: true }); return; }
    const tool = rar.checked ? 'winrar' : zip.checked ? '7zip' : 'builtin';
    const show = q('#exShow').checked;
    S.extract = { show, tool };
    saveSettings();
    modalClose();
    const id = state.reqSeq++;
    const label = { winrar: 'WinRAR', '7zip': '7-Zip', builtin: 'Windows' }[tool];
    const t = toast(`Extracting “${e.n}” with ${label}…`, { sticky: true, action: 'Cancel', onAction: () => invoke('cancel', { reqId: id }) });
    const ch = new Channel();
    ch.onmessage = (m) => {
      if (!m.finished) return;
      t.close();
      for (const x of state.tabs) softRefresh(x);
      if (m.error) return fail(m.error);
      toast(`Extracted to ${baseName(to)}.`);
      if (show) newTab(to, true), switchTab(state.active);
    };
    invoke('extract_archive', { path: src, dest: to, tool, reqId: id, onEvent: ch }).catch((err) => { t.close(); fail(err); });
  };
  q('[data-ok]').onclick = start;
  q('[data-x]').onclick = () => modalClose();
  dest.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') start(); if (ev.key === 'Escape') modalClose(); };
}
const COMPRESS_FORMATS = [
  ['zip', 'ZIP (.zip) - opens everywhere'],
  ['7z', '7-Zip (.7z) - smallest files'],
  ['rar', 'RAR (.rar)'],
  ['tar', 'TAR (.tar) - no compression'],
  ['tar.gz', 'TAR GZip (.tar.gz)'],
  ['tar.bz2', 'TAR BZip2 (.tar.bz2)'],
  ['tar.xz', 'TAR XZ (.tar.xz)'],
  ['tar.zst', 'TAR Zstandard (.tar.zst)'],
];
async function showCompress(tab, list) {
  const paths = list.map((e) => fullPath(tab, e));
  const parent = parentOf(paths[0]);
  if (!paths.every((p) => parentOf(p).toLowerCase() === parent.toLowerCase())) return toast('Select items from one folder at a time to compress them.', { err: true });
  let tools = { winrar: null, sevenzip: null };
  try { tools = await within(invoke('find_extractors'), 3500); } catch (err) { /* built-in only */ }
  const toolFor = (f) => (f === 'rar' ? 'winrar' : (f === 'zip' || f === '7z') && tools.sevenzip ? '7zip' : 'builtin');
  const toolName = { winrar: 'WinRAR', '7zip': '7-Zip', builtin: 'the tool built into Windows' };
  const one = list.length === 1 ? list[0] : null;
  const i = one && !one.d ? one.n.lastIndexOf('.') : -1;
  const defName = one ? (i > 0 ? one.n.slice(0, i) : one.n) : baseName(parent) || 'Archive';
  const what = one ? `“${esc(one.n)}”` : `${list.length} items`;
  const d = openModal(`<h3>Compress to</h3>
    <p>${what} will be compressed into a new file in this folder.</p>
    <label class="fld">Name<input type="text" id="cpName" spellcheck="false"></label>
    <label class="fld">Format<select id="cpFmt">${COMPRESS_FORMATS.map(([v, l]) => `<option value="${v}"${v === 'rar' && !tools.winrar ? ' disabled' : ''}>${l}${v === 'rar' && !tools.winrar ? ' - needs WinRAR' : ''}</option>`).join('')}</select></label>
    <p class="exNote" id="cpNote"></p>
    <div class="acts"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Compress</button></div>`);
  const q = (s) => d.querySelector(s);
  const name = q('#cpName'), fmt = q('#cpFmt');
  name.value = defName;
  fmt.value = COMPRESS_FORMATS.some(([v]) => v === S.compress.format) && !(S.compress.format === 'rar' && !tools.winrar) ? S.compress.format : 'zip';
  const note = () => { q('#cpNote').textContent = `Creates “${name.value.trim() || '…'}.${fmt.value}” using ${toolName[toolFor(fmt.value)]}. Nothing is overwritten.`; };
  note();
  name.oninput = note;
  fmt.onchange = note;
  name.focus();
  name.select();
  const start = () => {
    const n = name.value.trim(), format = fmt.value;
    if (!n) { name.focus(); return; }
    S.compress = { format };
    saveSettings();
    modalClose();
    const id = state.reqSeq++;
    const t = toast(`Compressing to ${n}.${format}…`, { sticky: true, action: 'Cancel', onAction: () => invoke('cancel', { reqId: id }) });
    const ch = new Channel();
    ch.onmessage = (m) => {
      if (!m.finished) return;
      t.close();
      if (m.error) { for (const x of state.tabs) softRefresh(x); return fail(m.error === 'Cancelled.' ? 'Compressing cancelled.' : 'Compressing failed: ' + m.error); }
      toast(`Created ${m.created}.`);
      for (const x of state.tabs) { if (x.path.toLowerCase() === parent.toLowerCase() && !x.search && !x.loading) { x.selectAfter = m.created; load(x); } else softRefresh(x); }
    };
    invoke('compress_archive', { paths, destDir: parent, name: n, format, tool: toolFor(format), reqId: id, onEvent: ch }).catch((err) => { t.close(); fail(err); });
  };
  q('[data-ok]').onclick = start;
  q('[data-x]').onclick = () => modalClose();
  name.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') start(); if (ev.key === 'Escape') modalClose(); };
  fmt.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Escape') modalClose(); };
}
function pin(path) {
  if (!S.pinned.includes(path)) S.pinned.push(path);
  renderSidebar();
  saveSettings();
}
async function pickIconFor(apply) {
  try {
    const name = await invoke('pick_icon');
    if (!name) return;
    apply(name);
    iconsChanged();
  } catch (e) { fail(e); }
}
function iconsChanged() {
  saveSettings();
  renderSidebar();
  refreshList(true);
  schedulePreview();
  if (!$('#settings').hidden) buildSettings();
}

// ------------------------------------------------------------------ Claude File Seer (built-in text editor)
const seer = { open: false, path: '', name: '', crlf: false, saved: '', readonly: false, findMode: false };
const seerEl = $('#seer'), seerText = $('#seerText');
const seerDirty = () => seer.open && !seer.readonly && seerText.value !== seer.saved;
let seerInfoTimer = 0;
function seerUpdate() {
  $('#seerDirty').hidden = !seerDirty();
  const v = seerText.value, pos = seerText.selectionStart, before = v.slice(0, pos);
  const ln = before.split('\n').length, col = pos - before.lastIndexOf('\n');
  const sel = Math.abs(seerText.selectionEnd - seerText.selectionStart);
  $('#seerPos').textContent = `Ln ${numFmt.format(ln)}, Col ${numFmt.format(col)}` + (sel ? ` · ${numFmt.format(sel)} selected` : '');
  clearTimeout(seerInfoTimer);
  seerInfoTimer = setTimeout(() => {
    let lines = 1;
    for (let i = 0; i < v.length; i++) if (v.charCodeAt(i) === 10) lines++;
    $('#seerInfo').textContent = `${numFmt.format(v.length)} characters · ${numFmt.format(lines)} lines · UTF-8 · ${seer.crlf ? 'Windows (CRLF)' : 'Unix (LF)'}${seer.readonly ? ' · Read-only' : ''}`;
  }, 120);
}
function seerApplyView() {
  seerText.style.whiteSpace = S.seerWrap ? 'pre-wrap' : 'pre';
  seerText.wrap = S.seerWrap ? 'soft' : 'off';
  seerText.style.fontSize = S.seerFont + 'px';
  $('#seerWrap').classList.toggle('on', S.seerWrap);
}
async function openSeer(path, name) {
  if (seer.open && !(await seerLeave())) return;
  let f;
  try { f = await within(invoke('read_text', { path }), 9000); } catch (e) { return fail(e); }
  if (f.binary && !(await confirmDlg('Not a text file', `“${name}” doesn't look like text - it may be a program or a picture. It would show as unreadable characters, and saving it would damage it, so it opens read-only.`, 'Open read-only', false, 'Cancel'))) return;
  const notes = [];
  if (f.truncated) notes.push('This file is larger than 8 MB - only the first 8 MB is shown, read-only.');
  if (f.binary) notes.push('Not a text file - opened read-only.');
  else if (f.readonly) notes.push('This file is marked read-only, so it can’t be saved here.');
  if (!f.binary && f.text.includes('�')) notes.push('This file isn’t saved as UTF-8 - some special characters may show as � and would change if you save.');
  seer.path = path;
  seer.name = name;
  seer.crlf = f.text.includes('\r\n');
  seer.readonly = f.readonly || f.binary || f.truncated;
  seer.findMode = false;
  const text = f.text.replace(/\r\n/g, '\n');
  seer.saved = text;
  seerText.value = text;
  seerText.readOnly = seer.readonly;
  for (const id of ['seerSave', 'seerUndo', 'seerRedo', 'seerReplaceAll']) $('#' + id).disabled = seer.readonly;
  $('#seerReplace').disabled = seer.readonly;
  $('#seerNote').textContent = notes.join('  ');
  $('#seerNote').classList.toggle('on', notes.length > 0);
  $('#seerName').textContent = name;
  $('#seerPath').textContent = parentOf(path);
  hideMenu();
  openSettings(false);
  seerEl.hidden = false;
  seer.open = true;
  seerApplyView();
  seerText.focus();
  seerText.setSelectionRange(0, 0);
  seerText.scrollTop = 0;
  seerUpdate();
}
async function seerSave() {
  if (!seer.open || seer.readonly) return false;
  const text = seerText.value;
  try {
    await invoke('write_text', { path: seer.path, content: seer.crlf ? text.replace(/\n/g, '\r\n') : text });
  } catch (e) { fail('Couldn’t save: ' + e); return false; }
  seer.saved = text;
  seerUpdate();
  toast(`Saved “${seer.name}”.`);
  for (const x of state.tabs) softRefresh(x);
  return true;
}
/** Save / Don't save / Cancel - resolves 'save', 'discard' or 'cancel'. */
function seerAskSave() {
  return new Promise((res) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; res(v); modalClose && modalClose(); } };
    const d = openModal(`<h3>Save changes to “${esc(seer.name)}”?</h3><p>If you don’t save, your changes will be lost.</p><div class="acts"><button class="btn" data-c>Cancel</button><button class="btn" data-n>Don’t save</button><button class="btn primary" data-s>Save</button></div>`, () => finish('cancel'));
    d.querySelector('[data-s]').onclick = () => finish('save');
    d.querySelector('[data-n]').onclick = () => finish('discard');
    d.querySelector('[data-c]').onclick = () => finish('cancel');
    d.querySelector('[data-s]').focus();
  });
}
/** Ask about unsaved changes. Resolves true when it is fine to close the current file. */
async function seerLeave() {
  if (!seerDirty()) return true;
  const c = await seerAskSave();
  if (c === 'cancel' || (c === 'save' && !(await seerSave()))) { seerText.focus(); return false; }
  return true;
}
async function seerExit() {
  if (!seer.open || !(await seerLeave())) return;
  seer.open = false;
  seerEl.hidden = true;
  seerText.value = '';
  seer.saved = '';
  listEl.focus();
}
function seerCopy() {
  const s = seerText.selectionStart, e = seerText.selectionEnd;
  const txt = s !== e ? seerText.value.slice(s, e) : seerText.value;
  const done = () => toast(s !== e ? 'Copied the selection.' : 'Copied everything.');
  (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(done, () => {
    seerText.focus();
    if (s === e) seerText.select();
    document.execCommand('copy');
    seerText.setSelectionRange(s, e);
    done();
  });
}
function seerFindNext(back) {
  const q = $('#seerFind').value;
  if (!q) { $('#seerFind').focus(); return; }
  const v = seerText.value.toLowerCase(), needle = q.toLowerCase();
  let i = back ? v.lastIndexOf(needle, Math.max(0, seerText.selectionStart - 1)) : v.indexOf(needle, seerText.selectionEnd);
  if (i < 0) i = back ? v.lastIndexOf(needle) : v.indexOf(needle); // wrap around
  if (i < 0) { toast(`“${q}” wasn’t found.`); return; }
  seerText.focus();
  seerText.setSelectionRange(i, i + q.length);
  if (!S.seerWrap) {
    const line = seerText.value.slice(0, i).split('\n').length - 1;
    const lh = parseFloat(getComputedStyle(seerText).lineHeight) || 20;
    seerText.scrollTop = Math.max(0, line * lh - seerText.clientHeight / 3);
  } else { seerText.blur(); seerText.focus(); } // makes the browser scroll the match into view
  seer.findMode = true; // the next Enter in the text finds again instead of adding a line
  seerUpdate();
}
function seerReplaceAll() {
  if (seer.readonly) return;
  const q = $('#seerFind').value, r = $('#seerReplace').value;
  if (!q) { toast('Type what to find first.'); $('#seerFind').focus(); return; }
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const count = (seerText.value.match(re) || []).length;
  if (!count) { toast(`“${q}” wasn’t found.`); return; }
  const next = seerText.value.replace(re, () => r);
  seerText.focus();
  seerText.select();
  document.execCommand('insertText', false, next); // keeps Undo working
  toast(`Replaced ${numFmt.format(count)} time${count === 1 ? '' : 's'}.`);
  seerUpdate();
}
function seerKey(ev) {
  const k = ev.key, ctrl = ev.ctrlKey || ev.metaKey, id = ev.target && ev.target.id;
  if (k === 'Escape') { ev.preventDefault(); if (id === 'seerFind' || id === 'seerReplace') seerText.focus(); else seerExit(); return; }
  if (ctrl && (k === 's' || k === 'S')) { ev.preventDefault(); seerSave(); return; }
  if (ctrl && (k === 'f' || k === 'F')) { ev.preventDefault(); $('#seerFind').focus(); $('#seerFind').select(); return; }
  if (ctrl && (k === 'h' || k === 'H')) { ev.preventDefault(); $('#seerReplace').focus(); return; }
  if (ctrl && (k === 'w' || k === 'W')) { ev.preventDefault(); seerExit(); return; }
  if (k === 'F3' || (ctrl && (k === 'g' || k === 'G'))) { ev.preventDefault(); seerFindNext(ev.shiftKey); return; }
  if (id === 'seerFind' && k === 'Enter') { ev.preventDefault(); seerFindNext(ev.shiftKey); return; }
  if (id === 'seerReplace' && k === 'Enter') { ev.preventDefault(); seerReplaceAll(); return; }
  if (ev.target === seerText) {
    if (k === 'Enter' && seer.findMode && !ctrl) { ev.preventDefault(); seerFindNext(ev.shiftKey); return; }
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(k)) seer.findMode = false;
    if (k === 'Tab' && !ctrl && !ev.altKey) { ev.preventDefault(); if (!seer.readonly) document.execCommand('insertText', false, '\t'); return; }
  }
  // keep the explorer's own shortcuts (new tab, reload, path bar...) from firing while editing
  if (k === 'F5' || k === 'F7' || (ctrl && 'tTlLnNeErRpPjJuU'.includes(k))) ev.preventDefault();
}
seerText.addEventListener('input', seerUpdate);
seerText.addEventListener('keyup', seerUpdate);
seerText.addEventListener('click', seerUpdate);
seerText.addEventListener('mousedown', () => { seer.findMode = false; });
seerText.addEventListener('select', seerUpdate);
$('#seerSave').onclick = () => seerSave();
$('#seerCopy').onclick = seerCopy;
$('#seerExit').onclick = () => seerExit();
$('#seerUndo').onclick = () => { seerText.focus(); document.execCommand('undo'); seerUpdate(); };
$('#seerRedo').onclick = () => { seerText.focus(); document.execCommand('redo'); seerUpdate(); };
$('#seerReplaceAll').onclick = seerReplaceAll;
$('#seerWrap').onclick = () => { S.seerWrap = !S.seerWrap; seerApplyView(); saveSettings(); seerText.focus(); };
$('#seerSmaller').onclick = () => { S.seerFont = Math.max(9, S.seerFont - 1); seerApplyView(); saveSettings(); };
$('#seerBigger').onclick = () => { S.seerFont = Math.min(32, S.seerFont + 1); seerApplyView(); saveSettings(); };

// ------------------------------------------------------------------ context menu
function showMenu(x, y, items) {
  const m = $('#ctx');
  m.innerHTML = '';
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { if (m.lastChild && m.lastChild.tagName !== 'HR') m.append(document.createElement('hr')); continue; }
    const b = document.createElement('button');
    b.innerHTML = `<span>${it[4] === 'danger' ? '<svg><use href="#i-trash"/></svg>' : ''}${esc(it[0])}</span>${it[2] ? `<kbd>${esc(it[2])}</kbd>` : ''}`;
    if (it[4]) b.classList.add(it[4]);
    b.disabled = it[3] === false;
    b.onclick = () => { hideMenu(); it[1](); };
    m.append(b);
  }
  m.hidden = false;
  menuToken++;
  menuAt = [x, y];
  placeMenu();
}
let menuToken = 0, menuAt = [0, 0];
function placeMenu() {
  const m = $('#ctx'), r = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(menuAt[0], innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(4, Math.min(menuAt[1], innerHeight - r.height - 6)) + 'px';
}
const hideMenu = () => { $('#ctx').hidden = true; menuToken++; };

// ---- options other apps added to Windows' right-click menu ("Edit with Notepad++", 7-Zip, ...)
// Read by a separate helper process, so a misbehaving app extension can't freeze this window.
const SHELL_SKIP_VERBS = new Set(['open', 'opennewwindow', 'opennewprocess', 'opennewtab', 'cut', 'copy', 'paste', 'pastelink', 'delete', 'rename', 'properties', 'link',
  'copyaspath', 'pintohome', 'pintohomefile', 'unpinfromhome', 'pintostartscreen', 'extract', 'previousversions', 'windows.modernshare', 'windows.share', 'newfolder', 'newlink']);
const SHELL_SKIP_LABELS = new Set(['give access to', 'include in library', 'send to']);
const shellCache = new Map();
function filterShell(items) {
  const out = [];
  for (const it of items) {
    if (!it.label || SHELL_SKIP_VERBS.has(it.verb.toLowerCase()) || SHELL_SKIP_LABELS.has(it.label.toLowerCase())) continue;
    if (it.children.length) {
      const kids = filterShell(it.children);
      if (kids.length) out.push({ ...it, children: kids });
    } else out.push(it);
  }
  return out;
}
function shellNodes(items, paths, bg) {
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const b = document.createElement('button');
    b.className = 'shell';
    if (it.children.length) {
      b.innerHTML = `<span>${esc(it.label)}</span><kbd>▸</kbd>`;
      const sub = document.createElement('div');
      sub.className = 'subm';
      sub.hidden = true;
      sub.append(shellNodes(it.children, paths, bg));
      b.onclick = () => { sub.hidden = !sub.hidden; b.lastChild.textContent = sub.hidden ? '▸' : '▾'; placeMenu(); };
      frag.append(b, sub);
    } else {
      b.innerHTML = `<span>${esc(it.label)}</span>`;
      b.onclick = () => {
        hideMenu();
        invoke('shell_invoke', { paths, bg, idx: it.idx, label: it.label })
          .then(() => setTimeout(() => { for (const x of state.tabs) softRefresh(x); }, 1500))
          .catch(fail);
      };
      frag.append(b);
    }
  }
  return frag;
}
function attachShell(paths, bg) {
  if (!S.appMenu || !paths.length) return;
  const token = menuToken, m = $('#ctx');
  const key = (bg ? 'bg|' : '') + paths.join('|');
  const box = document.createElement('div');
  m.append(box);
  let shown = null;
  const render = (json) => {
    if (json === shown) return;
    shown = json;
    let items = [];
    try { items = filterShell(JSON.parse(json || '[]')); } catch (e) { /* show nothing */ }
    box.innerHTML = '';
    if (items.length) {
      box.innerHTML = '<hr><div class="shellhead">From your apps</div>';
      box.append(shellNodes(items, paths, bg));
    }
    placeMenu();
  };
  if (shellCache.has(key)) render(shellCache.get(key));
  else { box.innerHTML = '<hr><div class="shellhead">Looking for app options…</div>'; placeMenu(); }
  within(invoke('shell_menu', { paths, bg }), 7000).then((json) => {
    shellCache.set(key, json);
    if (shellCache.size > 300) shellCache.delete(shellCache.keys().next().value);
    if (token === menuToken && !m.hidden) render(json);
  }).catch(() => { if (token === menuToken && shown === null) { box.innerHTML = ''; placeMenu(); } });
}
function itemMenu(x, y) {
  const tab = cur(), sel = selected(tab), one = sel.length === 1 ? sel[0] : null;
  const real = sel.every((e) => !e.kind);
  const full = one ? fullPath(tab, one) : '';
  const lp = full.toLowerCase(), ext = one ? extOf(one.n) : '';
  showMenu(x, y, [
    one && ['Open', () => openEntry(one), 'Enter'],
    one && !one.d && !one.kind && ['See with Claude File Seer', () => openSeer(full, one.n)],
    one && one.d && ['Open in new tab', () => openEntry(one, tab, true)],
    one && !one.d && (RUN_DIRECT.has(ext) || RUN_TERMINAL.has(ext)) && ['Run program', () => runProgram(full, RUN_TERMINAL.has(ext) ? 'terminal' : 'direct')],
    one && !one.d && RUN_TERMINAL_TOO.has(ext) && ['Run in a terminal (stays open)', () => runProgram(full, 'terminal')],
    one && !one.d && S.linux && LINUX_MAYBE.has(ext) && ['Run in Linux (WSL)', () => runProgram(full, 'linux')],
    one && !one.d && EXTRACTABLE.has(ext) && ['Extract folder…', () => showExtract(tab, one)],
    real && sel.length && ['Compress to…', () => showCompress(tab, sel)],
    '-',
    real && ['Cut', () => doCopy(true), 'Ctrl+X'],
    real && ['Copy', () => doCopy(false), 'Ctrl+C'],
    one && one.d && state.clip && ['Paste into this folder', () => doPaste(full)],
    '-',
    one && real && ['Rename', doRename, 'F2'],
    real && ['Delete', () => doDelete(false), 'Del', true, 'danger'],
    real && S.allowPermanentDelete && ['Delete forever', () => doDelete(true), 'Shift+Del', true, 'danger'],
    '-',
    one && ['Copy path', () => copyText(full)],
    one && one.d && ['Pin to sidebar', () => pin(full)],
    one && one.d && ['Set custom icon for this folder…', () => pickIconFor((n) => { S.icons.paths[lp] = n; })],
    one && S.icons.paths[lp] && ['Remove custom icon', () => { delete S.icons.paths[lp]; iconsChanged(); }],
    one && !one.d && ext && [`Set custom icon for all .${ext} files…`, () => pickIconFor((n) => { S.icons.ext[ext] = n; })],
    one && !one.d && THUMBABLE.has(ext) && !(one.a & CLOUD) && ['Use this picture as the icon for all folders', async () => {
      try { S.icons.folder = await invoke('import_icon', { path: full }); iconsChanged(); toast('Folder icon changed.'); } catch (e) { fail(e); }
    }],
    '-',
    ['Properties', propsForSelection, 'Alt+Enter'],
  ]);
  const paths = sel.map((e) => fullPath(tab, e));
  const sameParent = paths.every((p) => parentOf(p).toLowerCase() === parentOf(paths[0]).toLowerCase());
  if (sameParent && paths.length <= 40) attachShell(paths, false);
}
function bgMenu(x, y) {
  const tab = cur(), w = canWrite(tab);
  showMenu(x, y, [
    ['New folder', doNewFolder, 'Ctrl+Shift+N', w],
    ['Paste', () => doPaste(), 'Ctrl+V', w && !!state.clip],
    '-',
    ['Refresh', () => load(tab), 'F5'],
    ['Select all', selectAll, 'Ctrl+A'],
    '-',
    tab.path !== HOME && ['Pin this folder to sidebar', () => pin(tab.path)],
    tab.path !== HOME && ['Set custom icon for this folder…', () => pickIconFor((n) => { S.icons.paths[tab.path.toLowerCase()] = n; })],
    tab.path !== HOME && ['Copy path', () => copyText(tab.path)],
    tab.path !== HOME && ['Properties', propsForSelection, 'Alt+Enter'],
  ]);
  if (w) attachShell([tab.path], true);
}

// ------------------------------------------------------------------ settings panel
const lockOr = (html) => (state.fullSystem ? '<span class="lockon" title="Full system edition">Always on</span>' : html);
const sw = (attr, key, on) => `<div class="sw${on ? ' on' : ''}" ${attr}="${esc(key)}" role="switch" aria-checked="${!!on}" tabindex="0"></div>`;
const icoPrev = (name, fb) => `<span class="icoprev">${name ? `<img src="${ICON_URL}${encodeURIComponent(name)}" data-fb="${fb}">` : svg(fb)}</span>`;
function buildSettings() {
  const body = $('#settingsBody');
  const keep = body.scrollTop;
  const themeBtn = (t, i, saved) => `<button class="theme" data-theme="${saved ? 's' : 'p'}${i}" style="background:${esc(t.bg)};color:${esc(t.text)}"><b>${esc(t.name)}</b><i style="background:${esc(t.accent)}"></i><i style="background:${esc(t.text)}"></i>${saved ? `<span class="del" data-deltheme="${i}" title="Delete this theme">×</span>` : ''}</button>`;
  const color = (k, label) => `<div class="row"><div class="lbl">${label}</div><input type="text" data-hex="${k}" value="${esc(S.theme[k])}" maxlength="7" style="width:86px"><input type="color" data-color="${k}" value="${esc(S.theme[k])}"></div>`;
  const range = (k, label, min, max, unit) => `<div class="row"><div class="lbl">${label}</div><span data-rv="${k}">${S[k]}${unit}</span><input type="range" data-range="${k}" min="${min}" max="${max}" value="${S[k]}"></div>`;
  const extRows = Object.keys(S.icons.ext).sort().map((k) => `<div class="row">${icoPrev(S.icons.ext[k], 'file')}<div class="lbl">.${esc(k)} files</div><button class="btn" data-act="delExt" data-k="${esc(k)}">Remove</button></div>`).join('');
  const pathRows = Object.keys(S.icons.paths).sort().map((k) => `<div class="row">${icoPrev(S.icons.paths[k], 'folder')}<div class="lbl">${esc(baseName(k))}<small>${esc(k)}</small></div><button class="btn" data-act="delPath" data-k="${esc(k)}">Remove</button></div>`).join('');
  const modRows = state.mods.map((m) => {
    const err = m.error || state.modErr[m.name];
    const desc = (/^\s*(?:\/\*|\/\/)\s*(.+?)(?:\*\/|$)/m.exec(m.content) || [])[1] || (m.kind === 'css' ? 'Style mod' : 'Script mod');
    return `<div class="row"><div class="lbl">${esc(m.name)}<small>${esc(desc.trim())}</small>${err ? `<small class="bad">Error: ${esc(err)} - this mod was skipped, everything else is fine.</small>` : ''}</div>${sw('data-mod', m.name, S.mods[m.name])}</div>`;
  }).join('') || '<p class="note">No mods found yet. Put .css or .js files in the mods folder.</p>';
  const fonts = ['Segoe UI', 'Segoe UI Variable Text', 'Bahnschrift', 'Calibri', 'Verdana', 'Trebuchet MS', 'Georgia', 'Consolas', 'Cascadia Code', 'Comic Sans MS'];
  body.innerHTML = `
    <h3>Colors</h3>
    ${color('bg', 'Background color')}${color('text', 'Text color')}${color('accent', 'Accent color')}
    <div class="row"><div class="lbl">Quick switch</div><button class="btn" data-theme="p0">Dark</button><button class="btn" data-theme="p6">Light</button></div>
    <h3>Themes</h3>
    <div class="themes">${PRESETS.map((t, i) => themeBtn(t, i, false)).join('')}${S.savedThemes.map((t, i) => themeBtn(t, i, true)).join('')}</div>
    <div class="row"><div class="lbl"><small>Like your current colors? Keep them as your own theme.</small></div><button class="btn" data-act="saveTheme">Save current as theme…</button></div>
    <h3>Look &amp; feel</h3>
    ${range('fontSize', 'Text size', 10, 20, 'px')}${range('radius', 'Rounded corners', 0, 16, 'px')}${range('iconSize', 'Grid icon size', 40, 200, 'px')}
    <div class="row"><div class="lbl">Font<small style="font-family:&quot;${esc(S.font.replace(/"/g, ''))}&quot;;font-size:1.1em">${esc(S.font)}</small></div><button class="btn" data-act="pickFont">Pick font…</button></div>
    <div class="row"><div class="lbl">Opening animation<small>A short animation each time the app starts. Click or press a key to skip it.</small></div><button class="btn" data-act="playIntro">Play it now</button>${sw('data-toggle', 'intro', S.intro)}</div>
    <div class="row"><div class="lbl">Tutorial<small>The quick tour shown the first time the app was opened.</small></div><button class="btn" data-act="tour">Show it again</button></div>
    <h3>Toggles</h3>
    ${TOGGLES.map(([k, label, d]) => `<div class="row"><div class="lbl">${label}${d ? `<small>${d}</small>` : ''}</div>${sw('data-toggle', k, S[k])}</div>`).join('')}
    <h3>Custom icons</h3>
    <p class="note">Use your own pictures (PNG works best) as icons. Tip: you can also right-click any folder or file in the list.</p>
    <div class="row">${icoPrev(S.icons.folder, 'folder')}<div class="lbl">All folders</div><button class="btn" data-act="pickFolder">Choose PNG…</button>${S.icons.folder ? '<button class="btn" data-act="clearFolder">Remove</button>' : ''}</div>
    ${extRows}
    <div class="row"><div class="lbl">A file type<small>Type an ending such as mp3 or pdf, then pick a picture</small></div><input type="text" id="extIn" placeholder="e.g. mp3" style="width:86px" maxlength="12"><button class="btn" data-act="addExt">Choose PNG…</button></div>
    ${pathRows}
    <div class="row"><div class="lbl">One specific folder<small>Sets an icon for the folder open right now</small></div><button class="btn" data-act="addPath">Choose PNG for current folder…</button></div>
    <h3>Mods &amp; tweaks</h3>
    <p class="note">Mods are small .css (style) and .js (script) files in your mods folder. Switch each one on or off here. A broken mod only shows an error - it can't crash the app.</p>
    ${modRows}
    <div class="row"><div class="lbl"></div><button class="btn" data-act="openMods">Open mods folder</button><button class="btn" data-act="reloadMods">Reload mods</button></div>
    <div class="row"><div class="lbl">Your own CSS tweak<small>Applied instantly as you type</small></div></div>
    <textarea id="cssIn" spellcheck="false" placeholder="/* example */&#10;.item .nm { letter-spacing: .3px; }"></textarea>
    <h3>About &amp; updates</h3>
    <div class="row"><div class="lbl">Claude File version ${esc(state.app ? state.app.version : '…')}${state.fullSystem ? ' <span class="lockon">Full system</span>' : ''}<small>${esc(state.app ? state.app.folder : '')}</small></div><button class="btn" data-act="checkUpdate">Check for updates</button></div>
    ${state.fullSystem ? '<p class="note">Updates come from the full system channel, separate from the normal app. The check runs each start and cannot be switched off.</p>' : `<div class="row"><div class="lbl">Look for updates when the app starts<small>Asks GitHub for the newest version number. Nothing about you or your files is sent.</small></div>${sw('data-toggle', 'autoUpdate', S.autoUpdate)}</div>`}
    <div class="dangerbox">
      <h3>⚠ Dangerous</h3>
      <p class="note">${state.fullSystem ? '<b>Full system edition:</b> all of these are always on and cannot be switched off. Windows asks for administrator permission each time the app starts.' : 'Off by default. Each one asks you first before it switches on.'}</p>
      <div class="row"><div class="lbl">Linux apps support<small>Experimental. Runs Linux programs and .sh scripts through WSL (the Linux system inside Windows). Adds “Run in Linux” to the right-click menu.</small></div>${lockOr(sw('data-danger', 'linux', S.linux))}</div>
      <div class="row"><div class="lbl">See secret system files<small>Shows the files Windows hides for its own use, such as desktop.ini. They appear see-through and striped with a “system” tag.</small></div>${lockOr(sw('data-danger', 'showSystem', S.showSystem))}</div>
      <div class="row"><div class="lbl">Deep system access<small>The most dangerous one. Restarts Claude File as administrator (Windows asks for permission) and turns it into a full system file manager, like a root explorer on Android: every hidden and system file, hidden boot and recovery drives outside the normal Windows area, and the Linux system files. It switches itself off when you close the app, unless the switch below is on.${state.deep ? ' Script mods are paused while it is on.' : ''}</small></div>${lockOr(sw('data-deep', 'deep', state.deep))}</div>
      <div class="row"><div class="lbl">Keep deep system access on<small>Once deep system access has been turned on, it comes back every time you open Claude File - Windows asks for administrator permission at each start - until you switch this off. Remembered in the install manifest.</small></div>${lockOr(sw('data-danger', 'keepDeep', S.keepDeep))}</div>
    </div>
    <h3>Reset</h3>
    <div class="row"><div class="lbl">Put everything back<small>Colors, toggles, icons, mods and pinned folders return to how they were on first start</small></div><button class="btn danger" data-act="reset">Reset all settings</button></div>
    <p class="note">Shortcuts: Alt+←/→ back/forward · Alt+↑ up · Ctrl+T/W tabs · Ctrl+L path · Ctrl+F filter · F2 rename · Del delete · Ctrl+C/X/V · Ctrl+Shift+N new folder · F5 refresh · Alt+Enter properties · Ctrl+, settings</p>
    <h3 class="unh">Uninstall</h3>
    <div class="row"><div class="lbl">Remove Claude File from this PC<small>Fully uninstalls the app: the program, its shortcuts, and all your settings, themes, icons and mods. The app closes straight away.</small></div><button class="btn danger" data-act="uninstall">Uninstall app</button></div>`;
  $('#cssIn').value = S.customCss;
  armImages(body);
  body.scrollTop = keep;
}
function openSettings(open = true) {
  $('#settings').hidden = !open;
  if (open) buildSettings(); else $('#list').focus();
}
function applyTheme(t) {
  S.theme = { bg: t.bg, text: t.text, accent: t.accent };
  applySettings();
  saveSettings();
  buildSettings();
}
const sBody = $('#settingsBody');
sBody.addEventListener('click', async (ev) => {
  const t = ev.target;
  const tog = t.closest('[data-toggle]');
  if (tog) { const k = tog.dataset.toggle; S[k] = !S[k]; tog.classList.toggle('on', S[k]); applySettings(); saveSettings(); return; }
  if (t.closest('[data-deep]')) { if (state.deep) leaveDeep(); else enterDeep(); return; }
  const dz = t.closest('[data-danger]');
  if (dz) {
    const k = dz.dataset.danger;
    if (!S[k]) {
      const yes = k === 'linux'
        ? await confirmDlg('Linux apps support', 'This is not official, is not tested and is experimental. Are you sure you want to continue?', 'Yes', true, 'No')
        : k === 'keepDeep'
        ? await confirmDlg('Keep deep system access on', 'With this on, once you turn on deep system access it comes back EVERY time you open Claude File, until you switch it off here. Windows will ask for administrator permission at each start. This is dangerous: the app will always run with full power over this PC. Turn it on?', 'Yes', true, 'No', 3)
        : await confirmDlg('See secret system files', "Turn this on? This may be dangerous and may break your PC if you don't know what you are doing.", 'Yes', true, 'No');
      if (!yes) { buildSettings(); return; }
      S[k] = true;
      if (k === 'linux') invoke('linux_status').then((name) => toast(`Linux apps support is on (using ${name}).`), (e) => toast(`Linux apps support is on, but it can't run anything yet: ${e}`, { err: true }));
    } else S[k] = false;
    if (k === 'keepDeep') {
      // on while already in deep mode: remember it from now on; off: stop coming back (this session stays as it is)
      invoke('update_manifest', { patch: { deepAccess: S.keepDeep && state.deep } }).catch(() => {});
      if (!S.keepDeep && state.deep) toast('Deep system access will end when you close the app.');
    }
    applySettings();
    saveSettings();
    buildSettings();
    return;
  }
  const mod = t.closest('[data-mod]');
  if (mod) { const k = mod.dataset.mod; S.mods[k] = !S.mods[k]; if (!S.mods[k]) delete state.modErr[k]; applyMods(); measure(); refreshList(true); saveSettings(); buildSettings(); return; }
  const del = t.closest('[data-deltheme]');
  if (del) { ev.stopPropagation(); S.savedThemes.splice(+del.dataset.deltheme, 1); saveSettings(); buildSettings(); return; }
  const th = t.closest('[data-theme]');
  if (th) { const id = th.dataset.theme, src = id[0] === 's' ? S.savedThemes : PRESETS; if (src[+id.slice(1)]) applyTheme(src[+id.slice(1)]); return; }
  const act = t.closest('[data-act]');
  if (!act) return;
  const k = act.dataset.k;
  switch (act.dataset.act) {
    case 'saveTheme': {
      const name = await ask('Save theme', 'My theme', 'Save');
      if (name) { S.savedThemes.push({ name: name.slice(0, 30), ...S.theme }); saveSettings(); buildSettings(); }
      break;
    }
    case 'pickFont': showFontPicker(); break;
    case 'playIntro': playIntro(); break;
    case 'tour': startTour(); break;
    case 'checkUpdate': openSettings(false); checkForUpdate(true); break;
    case 'pickFolder': pickIconFor((n) => { S.icons.folder = n; }); break;
    case 'clearFolder': S.icons.folder = ''; iconsChanged(); break;
    case 'addExt': {
      const x = $('#extIn').value.trim().replace(/^\./, '').toLowerCase();
      if (!x) { toast('Type a file ending first, for example mp3.'); $('#extIn').focus(); break; }
      pickIconFor((n) => { S.icons.ext[x] = n; });
      break;
    }
    case 'delExt': delete S.icons.ext[k]; iconsChanged(); break;
    case 'delPath': delete S.icons.paths[k]; iconsChanged(); break;
    case 'addPath':
      if (cur().path === HOME) toast('Open a folder first, then come back here.');
      else pickIconFor((n) => { S.icons.paths[cur().path.toLowerCase()] = n; });
      break;
    case 'openMods': try { go(await invoke('mods_dir')); openSettings(false); } catch (e) { fail(e); } break;
    case 'reloadMods': await loadMods(); toast('Mods reloaded.'); break;
    case 'uninstall':
      if (state.deep) { toast('Leave deep system access first, then uninstall.', { err: true }); break; }
      if (await confirmDlg('Uninstall Claude File?', 'This fully removes Claude File from this PC: the program, its shortcuts, and all your settings, themes, icons and mods. The app will close now. (The program and your settings go to the Recycle Bin, in case you change your mind.)', 'Uninstall', true, 'Cancel', 3)) {
        try {
          await invoke('uninstall_app');
          await invoke('exit_app');
        } catch (e) { fail(e); }
      }
      break;
    case 'reset':
      if (await confirmDlg('Reset all settings?', 'Colors, toggles, custom icons, mods and pinned folders go back to their defaults. Your files are not touched.', 'Reset', true)) {
        S = structuredClone(DEFAULTS);
        if (state.fullSystem) state.realDanger = null;
        applySettings();
        saveSettings();
        buildSettings();
        toast('Settings reset to defaults.');
      }
      break;
  }
});
sBody.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.dataset.color) {
    S.theme[t.dataset.color] = t.value;
    sBody.querySelector(`[data-hex="${t.dataset.color}"]`).value = t.value;
  } else if (t.dataset.hex) {
    if (!/^#[0-9a-f]{6}$/i.test(t.value)) return;
    S.theme[t.dataset.hex] = t.value.toLowerCase();
    sBody.querySelector(`[data-color="${t.dataset.hex}"]`).value = t.value.toLowerCase();
  } else if (t.dataset.range) {
    S[t.dataset.range] = +t.value;
    sBody.querySelector(`[data-rv="${t.dataset.range}"]`).textContent = t.value + 'px';
  } else if (t.id === 'cssIn') S.customCss = t.value;
  else if (t.hasAttribute('data-font')) S.font = t.value;
  else return;
  applySettings();
  saveSettings();
});
sBody.addEventListener('keydown', (ev) => {
  if ((ev.key === ' ' || ev.key === 'Enter') && ev.target.classList.contains('sw')) { ev.preventDefault(); ev.target.click(); }
});

// ------------------------------------------------------------------ events
$('#tabs').addEventListener('click', (ev) => {
  const c = ev.target.closest('[data-close]');
  if (c) return closeTab(+c.dataset.close);
  if (ev.target.closest('#tabAdd')) return newTab(HOME);
  const t = ev.target.closest('[data-tab]');
  if (t) switchTab(+t.dataset.tab);
});
$('#tabs').addEventListener('auxclick', (ev) => { const t = ev.target.closest('[data-tab]'); if (t && ev.button === 1) closeTab(+t.dataset.tab); });
$('#btnBack').onclick = goBack;
$('#btnFwd').onclick = goFwd;
$('#btnUp').onclick = goUp;
$('#btnRefresh').onclick = () => load(cur());
$('#btnNewFolder').onclick = doNewFolder;
$('#btnSettings').onclick = () => openSettings($('#settings').hidden);
$('#settingsClose').onclick = () => openSettings(false);
$('#viewSeg').addEventListener('click', (ev) => { const b = ev.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
$('#colHead').addEventListener('click', (ev) => { const b = ev.target.closest('[data-sort]'); if (b) setSort(b.dataset.sort); });
$('#banner').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-b]');
  if (!b) return;
  const t = cur();
  if (b.dataset.b === 'stop') stopLoading(t);
  else if (b.dataset.b === 'retry') load(t);
  else if (b.dataset.b === 'up') goUp();
  else if (b.dataset.b === 'endsearch') { t.search = null; t.filter = ''; $('#filter').value = ''; syncTypeFilter(); load(t); }
});

// address bar
const addr = $('#address'), pathInput = $('#pathInput');
function editPath() {
  addr.classList.add('editing');
  pathInput.value = cur().path === HOME ? '' : cur().path;
  pathInput.focus();
  pathInput.select();
}
addr.addEventListener('click', (ev) => {
  const c = ev.target.closest('.crumb');
  if (c) return go(c.dataset.path);
  if (!addr.classList.contains('editing')) editPath();
});
pathInput.addEventListener('blur', () => addr.classList.remove('editing'));
pathInput.addEventListener('keydown', async (ev) => {
  ev.stopPropagation();
  if (ev.key === 'Escape') return listEl.focus();
  if (ev.key !== 'Enter') return;
  let p = pathInput.value.trim();
  listEl.focus();
  if (!p) return go(HOME);
  const user = state.home && (state.home.places.find((x) => x.kind === 'user') || {}).path;
  if (user) p = p.replace(/^~(?=$|[\\/])/, user).replace(/%userprofile%/i, user);
  p = normPath(p);
  let kind = 'dir';
  try { kind = await within(invoke('path_kind', { path: p }), 4500); } catch (e) { /* treat as folder; the listing shows the error */ }
  if (kind === 'file') { go(parentOf(p), cur(), { select: baseName(p) }); invoke('open_path', { path: p }).catch(fail); }
  else go(p);
});

// filter box
const filterEl = $('#filter');
filterEl.addEventListener('input', () => {
  const t = cur();
  t.filter = filterEl.value;
  $('#filterBox').classList.toggle('has', !!t.filter);
  syncTypeFilter();
  if (t.search) { t.search = null; load(t); return; }
  listEl.scrollTop = 0;
  viewChanged(t);
});
// "All types / .exe / .py …" picker: it just writes "*.exe" into the filter box.
const typeSel = $('#typeFilter');
function syncTypeFilter() {
  const ext = extQuery(filterEl.value);
  const known = ext && [...typeSel.options].some((o) => o.value === ext);
  typeSel.value = !ext ? '' : known ? ext : 'other';
  typeSel.classList.toggle('on', !!ext);
}
typeSel.addEventListener('change', async () => {
  let ext = typeSel.value;
  if (ext === 'other') {
    const typed = await ask('Show only one file type', '', 'Show', 'Type a file ending, for example mp3, docx or bat.');
    ext = (typed || '').trim().replace(/^\*?\./, '').toLowerCase();
    if (!/^[a-z0-9]+$/.test(ext)) { syncTypeFilter(); return; }
  }
  filterEl.value = ext ? '*.' + ext : '';
  filterEl.dispatchEvent(new Event('input'));
  listEl.focus();
});
filterEl.addEventListener('keydown', (ev) => {
  ev.stopPropagation();
  const t = cur();
  if (ev.key === 'Escape') { clearFilter(); listEl.focus(); }
  else if (ev.key === 'Enter' && filterEl.value.trim() && t.path !== HOME) { t.search = filterEl.value.trim(); load(t); renderChrome(); }
  else if (ev.key === 'ArrowDown') { listEl.focus(); if (t.view.length) selectIndex(0); ev.preventDefault(); }
});
function clearFilter() {
  const t = cur();
  if (!t.filter && !t.search) return;
  filterEl.value = '';
  t.filter = '';
  $('#filterBox').classList.remove('has');
  syncTypeFilter();
  if (t.search) { t.search = null; load(t); } else viewChanged(t);
}
$('#filterClear').onclick = clearFilter;

// sidebar
$('#sidebar').addEventListener('click', (ev) => { const i = ev.target.closest('.sb-i'); if (i) go(i.dataset.path); });
$('#sidebar').addEventListener('auxclick', (ev) => { const i = ev.target.closest('.sb-i'); if (i && ev.button === 1) newTab(i.dataset.path); });
$('#sidebar').addEventListener('contextmenu', (ev) => {
  const i = ev.target.closest('.sb-i');
  if (!i) return;
  const p = i.dataset.path;
  showMenu(ev.clientX, ev.clientY, [
    ['Open', () => go(p)],
    ['Open in new tab', () => newTab(p)],
    p !== HOME && ['Set custom icon…', () => pickIconFor((n) => { S.icons.paths[p.toLowerCase()] = n; })],
    S.icons.paths[p.toLowerCase()] && ['Remove custom icon', () => { delete S.icons.paths[p.toLowerCase()]; iconsChanged(); }],
    i.dataset.pin !== undefined && ['Unpin', () => { S.pinned.splice(+i.dataset.pin, 1); renderSidebar(); saveSettings(); }],
  ]);
});

// list
const idxOf = (ev) => { const el = ev.target.closest('.item'); return el ? +el.dataset.i : -1; };
listEl.addEventListener('click', (ev) => {
  const i = idxOf(ev);
  if (i < 0) return clearSel();
  if (ev.ctrlKey) return selectIndex(i, 'toggle');
  if (ev.shiftKey) return selectIndex(i, 'range');
  selectIndex(i);
  if (S.singleClick) openEntry(cur().view[i]);
});
listEl.addEventListener('dblclick', (ev) => {
  const i = idxOf(ev);
  if (i >= 0 && !S.singleClick && !ev.ctrlKey && !ev.shiftKey) openEntry(cur().view[i]);
});
listEl.addEventListener('auxclick', (ev) => {
  const i = idxOf(ev);
  if (i >= 0 && ev.button === 1 && cur().view[i].d) openEntry(cur().view[i], cur(), true);
});
listEl.addEventListener('contextmenu', (ev) => {
  const i = idxOf(ev), tab = cur();
  if (i < 0) { clearSel(); return bgMenu(ev.clientX, ev.clientY); }
  if (!tab.sel.has(keyOf(tab.view[i]))) selectIndex(i);
  itemMenu(ev.clientX, ev.clientY);
});
document.addEventListener('contextmenu', (ev) => { if (!ev.target.closest('input, textarea')) ev.preventDefault(); });
document.addEventListener('mousedown', (ev) => {
  if (!ev.target.closest('#ctx')) hideMenu();
  if (ev.button === 3) { ev.preventDefault(); if (!seer.open) goBack(); }
  if (ev.button === 4) { ev.preventDefault(); if (!seer.open) goFwd(); }
  if (ev.target === $('#modal')) modalClose && modalClose();
  if (!$('#settings').hidden && !ev.target.closest('#settings, #btnSettings, #modal, #ctx, #toasts, #intro')) openSettings(false);
});
window.addEventListener('blur', hideMenu);

// keyboard
let typed = '', typedAt = 0;
document.addEventListener('keydown', (ev) => {
  const k = ev.key, ctrl = ev.ctrlKey, alt = ev.altKey, shift = ev.shiftKey;
  if (deepIntroShowing()) { ev.preventDefault(); return; } // nothing works until the warning is closed with its X
  if ($('#update')) { if (k === 'Escape' && !$('#update').classList.contains('busy')) $('#update').remove(); ev.preventDefault(); return; }
  if (tour.on) {
    ev.preventDefault();
    if (k === 'Escape') endTour(); else if (k === 'ArrowRight' || k === 'Enter' || k === ' ') tourGo(1); else if (k === 'ArrowLeft') tourGo(-1);
    return;
  }
  endIntro();
  // Never let the embedded browser do its own thing (reload, find bar, print...).
  if (k === 'F5' || k === 'F3' || k === 'F7' || (ctrl && 'rRpPgGjJuU'.includes(k))) ev.preventDefault();
  if (seer.open && !modalClose) { seerKey(ev); return; } // the Seer editor gets the keyboard while it is open
  if (k === 'Escape') {
    if (!$('#ctx').hidden) return hideMenu();
    if (modalClose) return modalClose();
    if (!$('#settings').hidden) return openSettings(false);
    const t = cur();
    if (t.loading) return stopLoading(t);
    if (t.filter || t.search) return clearFilter();
    return clearSel();
  }
  if (modalClose) return;
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (ctrl && k === ',') { ev.preventDefault(); return openSettings($('#settings').hidden); }
  if (inField) return;
  const tab = cur(), n = tab.view.length;
  const move = (to) => { ev.preventDefault(); if (!n) return; selectIndex(Math.max(0, Math.min(n - 1, to)), shift ? 'range' : undefined); };
  const f = tab.focus < 0 ? -1 : tab.focus;
  const page = Math.max(1, Math.floor(listEl.clientHeight / M.ch) - 1) * M.cols;
  if (alt && k === 'ArrowLeft') { ev.preventDefault(); return goBack(); }
  if (alt && k === 'ArrowRight') { ev.preventDefault(); return goFwd(); }
  if (alt && k === 'ArrowUp') { ev.preventDefault(); return goUp(); }
  if (alt && k === 'Enter') { ev.preventDefault(); return propsForSelection(); }
  if (alt && (k === 'd' || k === 'D')) { ev.preventDefault(); return editPath(); }
  if (ctrl) {
    const key = k.toLowerCase();
    const map = {
      a: selectAll, c: () => doCopy(false), x: () => doCopy(true), v: () => doPaste(), t: () => newTab(HOME), w: () => closeTab(state.active),
      l: editPath, f: () => filterEl.focus(), e: () => filterEl.focus(), r: () => load(tab),
      tab: () => switchTab((state.active + (shift ? state.tabs.length - 1 : 1)) % state.tabs.length),
      n: () => (shift ? doNewFolder() : newTab(tab.path)),
      1: () => setView('details'), 2: () => setView('list'), 3: () => setView('grid'),
    };
    if (map[key]) { ev.preventDefault(); map[key](); }
    return;
  }
  switch (k) {
    case 'ArrowDown': return move(f < 0 ? 0 : f + M.cols);
    case 'ArrowUp': return move(f < 0 ? 0 : f - M.cols >= 0 ? f - M.cols : f);
    case 'ArrowRight': return M.cols > 1 ? move(f + 1) : undefined;
    case 'ArrowLeft': return M.cols > 1 ? move(f - 1) : undefined;
    case 'Home': return move(0);
    case 'End': return move(n - 1);
    case 'PageDown': return move(f + page);
    case 'PageUp': return move(Math.max(0, f - page));
    case 'Enter': { ev.preventDefault(); const sel = selected(tab); if (sel.length === 1) openEntry(sel[0]); else for (const e of sel.filter((x) => !x.d).slice(0, 10)) openEntry(e); return; }
    case 'Backspace': ev.preventDefault(); return goBack();
    case 'F2': return doRename();
    case 'Delete': return doDelete(shift);
    case 'F5': return load(tab);
  }
  if (k.length === 1 && !alt) {
    const now = Date.now();
    typed = now - typedAt > 900 ? k : typed + k;
    typedAt = now;
    const q = typed.toLowerCase();
    const start = typed.length === 1 ? f + 1 : Math.max(0, f);
    for (let j = 0; j < n; j++) {
      const i = (start + j) % n;
      if (tab.view[i].n.toLowerCase().startsWith(q)) { selectIndex(i); break; }
    }
    ev.preventDefault();
  }
});
window.addEventListener('error', (ev) => { console.error(ev.error || ev.message); });
window.addEventListener('unhandledrejection', (ev) => { console.error(ev.reason); ev.preventDefault(); });

// ------------------------------------------------------------------ start
async function init() {
  const load0 = document.createElement('span');
  load0.id = 'statusLoad';
  $('#statusRight').append(load0);
  let warn = null;
  try {
    S = merge(DEFAULTS, JSON.parse(await within(invoke('load_settings'), 5000)));
  } catch (e) {
    S = structuredClone(DEFAULTS);
    warn = "Your settings file couldn't be read, so default settings are being used.";
  }
  // Full system edition (a separate build): remember the real values of the forced settings,
  // so they are never written into the settings file that every install on this PC shares.
  state.fullSystem = !!window.__CF_FULL_SYSTEM__;
  if (state.fullSystem) state.realDanger = { linux: S.linux, showSystem: S.showSystem, keepDeep: S.keepDeep, autoUpdate: S.autoUpdate };
  // The install manifest decides whether the first-run tutorial is still owed:
  // a fresh install says tutorial = true; finishing the tutorial sets it to false.
  try {
    const man = await within(invoke('read_manifest'), 3000);
    if (man.tutorial === true) S.tutorialDone = false;
    else if (man.tutorial === false) S.tutorialDone = true;
  } catch (e) { /* keep what the settings say */ }
  applySettings();
  syncManifest();
  const paths = S.restoreTabs && S.session.tabs.length ? S.session.tabs.slice(0, 20) : [HOME];
  const active = S.session.active || 0;
  for (const p of paths) newTab(p, false);
  state.active = Math.min(active, state.tabs.length - 1);
  try {
    const arg = await within(invoke('startup_path'), 2000);
    if (arg) newTab(arg, true);
  } catch (e) { /* no start folder given */ }
  switchTab(state.active);
  listEl.focus();
  loadHome();
  loadMods();
  loadDeep();
  maybeFirstRunTour();
  invoke('app_info').then((a) => { state.app = a; }).catch(() => {});
  if (state.fullSystem || (S.autoUpdate && !window.__CF_DEEP__)) setTimeout(() => checkForUpdate(false), 2500);
  if (warn) toast(warn, { err: true });
  if (window.__CF_DEEP_REFUSED__ && state.fullSystem) toast("Full system edition: Windows didn't give administrator permission this time, so Claude File started without deep system access. It will ask again next time.", { err: true });
  else if (window.__CF_DEEP_REFUSED__) toast("Deep system access is set to stay on, but Windows didn't give administrator permission this time, so Claude File started normally. To stop being asked, switch off “Keep deep system access on” in Settings > Dangerous.", { err: true });
}
init().catch((e) => { document.body.insertAdjacentHTML('beforeend', `<div class="toast err" style="position:fixed;left:20px;top:20px;z-index:999">Claude File couldn't start: ${esc(e)}</div>`); });
