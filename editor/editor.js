'use strict';

/* ---------- Storage ---------- */

const IDB_NAME = 'snapnotate';
const IDB_VERSION = 1;
const IDB_STORE = 'captures';
const IDB_KEY = 'current';
const PREFS_KEY = 'snapnotate.prefs';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbRequest(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, mode);
      const req = fn(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

const idbGet = (key) => idbRequest('readonly', store => store.get(key));
const idbPut = (key, value) => idbRequest('readwrite', store => store.put(value, key));
// Deletes the stored capture only if it is still the one this tab loaded. A newer capture,
// opened in another editor tab, is kept.
function deleteOwnCapture() {
  const ts = state.captureTs;
  if (ts == null) return Promise.resolve();
  return idbRequest('readwrite', store => {
    const req = store.get(IDB_KEY);
    req.onsuccess = () => { if (req.result && req.result.ts === ts) store.delete(IDB_KEY); };
    return req;
  });
}

const DEFAULT_PREFS = { color: '#ef4444', width: 4, fontSize: 22, blurAmt: 12, blurMode: 'solid', fill: false };
// Below this strength, pixelated or blurred text can stay readable. Same as the slider's min.
const MIN_BLUR = 8;

function loadPrefs() {
  try {
    const prefs = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
    prefs.blurAmt = Math.max(MIN_BLUR, prefs.blurAmt);
    // Pixelate and blur can be reversed, so every editor starts on the safe redaction style.
    prefs.blurMode = DEFAULT_PREFS.blurMode;
    return prefs;
  } catch (_) {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch (_) {}
}

/* ---------- State ---------- */

const state = {
  image: null,
  shapes: [],
  history: [],
  redo: [],
  version: 0,
  savedVersion: 0,
  active: null,
  selected: null,
  tool: 'select',
  prefs: loadPrefs(),
  scale: 1,
  fitMode: 'auto',
  cropRect: null,
  textPending: null,
  captureTs: null
};

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const STAGE_PAD_X = 80;
const STAGE_PAD_Y = 144;
const TEXT_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const TOOL_KEYS = { v: 'select', p: 'pen', h: 'highlighter', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', b: 'blur', c: 'crop' };
const TOOL_KIND = { pen: 'stroke', highlighter: 'stroke', line: 'stroke', arrow: 'stroke', rect: 'shape', ellipse: 'shape', text: 'text', blur: 'blur' };
// Option name -> property name on a shape (and on the pending text editor).
const SHAPE_KEY = { color: 'color', width: 'width', fontSize: 'size', blurAmt: 'radius', blurMode: 'mode', fill: 'fill' };

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const area = $('canvasArea');
const textInput = $('textInput');
const optionsBar = $('optionsBar');
const cropBar = $('cropBar');
const measureCtx = document.createElement('canvas').getContext('2d');

let pointer = null; // the in-progress pointer interaction
let spaceHeld = false;
let renderQueued = false;
let pendingStyle = null;
let skipUnloadWarning = false;

init();

/* ---------- Boot ---------- */

async function init() {
  bindUI();
  applyPlatformKeys();
  setTool('select');
  let data;
  try {
    data = await idbGet(IDB_KEY);
  } catch (e) {
    showEmpty('Could not open the capture', `The browser blocked access to local storage (${errorText(e)}). Take the screenshot again, or paste an image here.`, true);
    return;
  }
  if (data && data.error) {
    showEmpty('Capture failed', `${data.error} You can try again from the Snapnotate button, or paste an image here.`, true);
    return;
  }
  if (!data || !data.blob) {
    showEmpty();
    return;
  }
  state.captureTs = data.ts;
  claimCapture(data.ts);
  try {
    await loadImageBlob(data.blob);
    if (data.notice) toast(data.notice);
  } catch (_) {
    showEmpty('Could not load the capture', 'The saved screenshot is damaged. Take it again, or paste an image here.', true);
  }
}

async function currentTabId() {
  try {
    const tab = await chrome.tabs.getCurrent();
    return tab ? tab.id : null;
  } catch (_) {
    return null;
  }
}

// Marks the stored capture as owned by this tab, so the background deletes it when the tab
// closes. The capture is only updated if it is still the same one (matched by timestamp).
async function claimCapture(ts) {
  const tabId = await currentTabId();
  if (tabId == null) return;
  try {
    await idbRequest('readwrite', store => {
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const r = req.result;
        if (r && r.ts === ts && r.tabId !== tabId) store.put({ ...r, tabId }, IDB_KEY);
      };
      return req;
    });
  } catch (_) {}
}

function errorText(e) {
  return (e && e.message) || String(e);
}

function showEmpty(title, text, isError) {
  document.body.classList.add('is-empty');
  const empty = $('empty');
  if (title) $('emptyTitle').textContent = title;
  if (text) $('emptyText').textContent = text;
  empty.classList.toggle('is-error', !!isError);
  empty.querySelector('use').setAttribute('href', isError ? '#i-alert' : '#i-image');
  empty.hidden = false;
}

function loadImageBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      state.image = img;
      document.body.classList.remove('is-empty');
      $('empty').hidden = true;
      layoutCanvas();
      render();
      updateChrome();
      resolve();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image could not be decoded'));
    };
    img.src = url;
  });
}

/* ---------- Layout and zoom ---------- */

function layoutCanvas() {
  canvas.width = state.image.naturalWidth;
  canvas.height = state.image.naturalHeight;
  state.fitMode = 'auto';
  fitToStage();
}

function stageSpace() {
  return {
    w: Math.max(50, area.clientWidth - STAGE_PAD_X),
    h: Math.max(50, area.clientHeight - STAGE_PAD_Y)
  };
}

function fitToStage() {
  const { w, h } = stageSpace();
  const whole = Math.min(1, w / canvas.width, h / canvas.height);
  let next = whole;
  // Tall full-page captures shrink to a sliver when fit whole; fit their width and scroll instead.
  if (state.fitMode === 'auto' && canvas.width * whole < w * 0.5) next = Math.min(1, w / canvas.width);
  applyScale(next);
  area.scrollTop = 0;
}

function applyScale(next) {
  state.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
  canvas.style.width = Math.round(canvas.width * state.scale) + 'px';
  canvas.style.height = Math.round(canvas.height * state.scale) + 'px';
  if (state.textPending) updateTextOverlay();
  updateChrome();
}

function setScale(next, anchorX, anchorY) {
  if (!state.image) return;
  const prev = state.scale;
  const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
  if (Math.abs(clamped - prev) < 1e-6) return;
  const rect = canvas.getBoundingClientRect();
  const areaRect = area.getBoundingClientRect();
  const cx = anchorX != null ? anchorX : areaRect.left + areaRect.width / 2;
  const cy = anchorY != null ? anchorY : areaRect.top + areaRect.height / 2;
  const imgX = (cx - rect.left) / prev;
  const imgY = (cy - rect.top) / prev;
  state.fitMode = null;
  applyScale(clamped);
  const after = canvas.getBoundingClientRect();
  area.scrollLeft += after.left + imgX * state.scale - cx;
  area.scrollTop += after.top + imgY * state.scale - cy;
  render();
}

function zoomStep(dir) {
  const steps = [0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
  const cur = state.scale;
  const next = dir > 0 ? steps.find(s => s > cur + 1e-3) : [...steps].reverse().find(s => s < cur - 1e-3);
  if (next) setScale(next);
}

function zoomFit() {
  if (!state.image) return;
  state.fitMode = 'whole';
  fitToStage();
  render();
}

function zoomActual() {
  setScale(1);
}

/* ---------- Rendering ---------- */

function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function render() {
  if (!state.image) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state.image, 0, 0);
  drawAllShapes(ctx, state.textPending && state.textPending.editing);
  if (state.active) drawShape(ctx, state.active);
  if (state.selected && state.tool === 'select') drawSelection(state.selected);
  if (state.cropRect) drawCropOverlay();
}

function drawAllShapes(c, skip) {
  for (const s of state.shapes) if (s.type !== 'text' && s !== skip) drawShape(c, s);
  for (const s of state.shapes) if (s.type === 'text' && s !== skip) drawShape(c, s);
}

function drawShape(c, s) {
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = s.color;
  c.fillStyle = s.color;
  c.lineWidth = s.width;
  if (s.type === 'pen') {
    strokePath(c, s.points);
  } else if (s.type === 'highlighter') {
    c.globalAlpha = 0.32;
    c.lineWidth = s.width * 4;
    strokePath(c, s.points);
  } else if (s.type === 'line') {
    c.beginPath();
    c.moveTo(s.x1, s.y1);
    c.lineTo(s.x2, s.y2);
    c.stroke();
  } else if (s.type === 'arrow') {
    drawArrow(c, s.x1, s.y1, s.x2, s.y2, s.width);
  } else if (s.type === 'rect') {
    const { x, y, w, h } = norm(s);
    if (s.fill) c.fillRect(x, y, w, h);
    else c.strokeRect(x, y, w, h);
  } else if (s.type === 'ellipse') {
    const { x, y, w, h } = norm(s);
    c.beginPath();
    c.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
    if (s.fill) c.fill();
    else c.stroke();
  } else if (s.type === 'text') {
    c.font = `${s.size}px ${TEXT_FONT_FAMILY}`;
    c.textBaseline = 'top';
    let y = s.y;
    for (const ln of String(s.text).split('\n')) {
      c.fillText(ln, s.x, y);
      y += s.size * 1.2;
    }
  } else if (s.type === 'blur') {
    drawRedaction(c, s);
  }
  c.restore();
}

// Quadratic curves through stroke midpoints give smooth freehand lines without extra points.
function strokePath(c, pts) {
  if (!pts.length) return;
  c.beginPath();
  c.moveTo(pts[0].x, pts[0].y);
  if (pts.length < 3) {
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      c.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    c.lineTo(last.x, last.y);
  }
  c.stroke();
}

function drawArrow(c, x1, y1, x2, y2, w) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 1) return;
  const head = Math.min(Math.max(12, w * 3.5), len);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const bx = x2 - head * 0.8 * Math.cos(angle);
  const by = y2 - head * 0.8 * Math.sin(angle);
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(bx, by);
  c.stroke();
  c.beginPath();
  c.moveTo(x2, y2);
  c.lineTo(x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7));
  c.lineTo(x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7));
  c.closePath();
  c.fill();
}

function norm(s) {
  let { x, y, w, h } = s;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  return { x, y, w, h };
}

function drawRedaction(c, s) {
  const { x, y, w, h } = norm(s);
  if (w < 2 || h < 2) return;
  if (s.mode === 'solid') {
    // Whole pixels only: a fractional edge would blend with the content under it.
    const x0 = Math.floor(x), y0 = Math.floor(y);
    c.fillStyle = '#111827';
    c.fillRect(x0, y0, Math.ceil(x + w) - x0, Math.ceil(y + h) - y0);
    return;
  }
  const strength = Math.max(MIN_BLUR, s.radius || 12);
  // Over an earlier annotation, pixelate and blur work on what is already drawn: the original
  // image would bring back content that the annotation covers. Elsewhere they read the original,
  // because reading the output canvas is slow on large captures.
  const source = touchesEarlierShape(s, strength * 2) ? c.canvas : state.image;
  const average = averageColor(source, x, y, w, h);
  if (s.mode === 'pixelate') {
    const block = Math.max(3, Math.round(strength * 1.25));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.ceil(w / block));
    small.height = Math.max(1, Math.ceil(h / block));
    const sctx = small.getContext('2d');
    // High quality makes the downscale average each block instead of sampling a few pixels.
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source, x, y, w, h, 0, 0, small.width, small.height);
    c.imageSmoothingEnabled = false;
    c.beginPath();
    c.rect(x, y, w, h);
    c.clip();
    // Blocks that reach past the image edge are partly transparent, so they need an opaque base.
    c.fillStyle = average;
    c.fillRect(x, y, w, h);
    c.drawImage(small, x, y, small.width * block, small.height * block);
    return;
  }
  const pad = Math.ceil(strength * 2);
  const ox = Math.floor(x) - pad;
  const oy = Math.floor(y) - pad;
  const sw = Math.ceil(w) + pad * 2;
  const sh = Math.ceil(h) + pad * 2;
  // The blur source must be opaque past the image edges. Transparent pixels there make the
  // blurred layer fade out at a border and let the sharp original show through.
  const src = document.createElement('canvas');
  src.width = sw;
  src.height = sh;
  const sctx = src.getContext('2d');
  sctx.fillStyle = average;
  sctx.fillRect(0, 0, sw, sh);
  sctx.drawImage(source, -ox, -oy);
  const off = document.createElement('canvas');
  off.width = sw;
  off.height = sh;
  const octx = off.getContext('2d');
  octx.filter = `blur(${strength}px)`;
  octx.drawImage(src, 0, 0);
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.fillStyle = average;
  c.fillRect(x, y, w, h);
  c.drawImage(off, ox, oy);
}

// Text is drawn last, so it is never under a redaction. A shape being drawn is not in the list yet.
function touchesEarlierShape(s, margin) {
  const a = norm(s);
  const index = state.shapes.indexOf(s);
  return state.shapes.slice(0, index < 0 ? undefined : index).some(o => {
    if (o.type === 'text') return false;
    const b = shapeBounds(o);
    const m = margin + (o.width || 0);
    return a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
  });
}

function averageColor(source, x, y, w, h) {
  const one = document.createElement('canvas');
  one.width = one.height = 1;
  const octx = one.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(source, x, y, w, h, 0, 0, 1, 1);
  const [r, g, b] = octx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

function screenPx() {
  return 1 / Math.max(state.scale, 0.0001);
}

function drawSelection(s) {
  const b = shapeBounds(s);
  const px = screenPx();
  const pad = 5 * px;
  ctx.save();
  ctx.lineWidth = 1.5 * px;
  ctx.strokeStyle = '#ffffff';
  ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
  ctx.strokeStyle = '#0d9488';
  ctx.setLineDash([5 * px, 4 * px]);
  ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
  ctx.restore();
}

function drawCropOverlay() {
  const { x, y, w, h } = norm(state.cropRect);
  const px = screenPx();
  ctx.save();
  ctx.fillStyle = 'rgba(8, 10, 12, 0.55)';
  ctx.beginPath();
  ctx.rect(0, 0, canvas.width, canvas.height);
  if (w > 0 && h > 0) ctx.rect(x, y, w, h);
  ctx.fill('evenodd');
  if (w > 0 && h > 0) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = px;
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
      ctx.moveTo(x + (w * i) / 3, y);
      ctx.lineTo(x + (w * i) / 3, y + h);
      ctx.moveTo(x, y + (h * i) / 3);
      ctx.lineTo(x + w, y + (h * i) / 3);
    }
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5 * px;
    ctx.strokeRect(x, y, w, h);
    const len = Math.min(18 * px, w / 2, h / 2);
    ctx.lineWidth = 4 * px;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (const [cx, cy, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
      ctx.moveTo(cx + dx * len, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * len);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/* ---------- Geometry ---------- */

function getPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / state.scale, y: (e.clientY - r.top) / state.scale };
}

function clampToCanvas(p) {
  return { x: Math.max(0, Math.min(canvas.width, p.x)), y: Math.max(0, Math.min(canvas.height, p.y)) };
}

function insideCanvas(p) {
  return p.x >= 0 && p.y >= 0 && p.x <= canvas.width && p.y <= canvas.height;
}

function textBounds(s) {
  measureCtx.font = `${s.size}px ${TEXT_FONT_FAMILY}`;
  const lines = String(s.text).split('\n');
  let maxW = 0;
  for (const ln of lines) maxW = Math.max(maxW, measureCtx.measureText(ln).width);
  return { x: s.x, y: s.y, w: Math.max(maxW, 8), h: Math.max(lines.length * s.size * 1.2, s.size) };
}

function shapeBounds(s) {
  if (s.type === 'text') return textBounds(s);
  if (s.type === 'rect' || s.type === 'ellipse' || s.type === 'blur') return norm(s);
  let pts;
  let pad;
  if (s.type === 'line' || s.type === 'arrow') {
    pts = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
    pad = s.type === 'arrow' ? Math.max(12, s.width * 3.5) / 2 : s.width / 2;
  } else {
    pts = s.points;
    pad = (s.type === 'highlighter' ? s.width * 4 : s.width) / 2;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
}

function hitTestShape(p, onlyText) {
  const tol = 4 * screenPx();
  for (let i = state.shapes.length - 1; i >= 0; i--) {
    const s = state.shapes[i];
    if (s.type === 'text' && shapeContains(s, p, tol)) return s;
  }
  if (onlyText) return null;
  for (let i = state.shapes.length - 1; i >= 0; i--) {
    const s = state.shapes[i];
    if (s.type !== 'text' && shapeContains(s, p, tol)) return s;
  }
  return null;
}

function shapeContains(s, p, tol) {
  if (s.type === 'text') {
    const b = textBounds(s);
    return p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
  }
  if (s.type === 'rect' || s.type === 'blur') {
    const { x, y, w, h } = norm(s);
    const t = tol + (s.fill || s.type === 'blur' ? 0 : s.width / 2);
    return p.x >= x - t && p.x <= x + w + t && p.y >= y - t && p.y <= y + h + t;
  }
  if (s.type === 'ellipse') {
    const { x, y, w, h } = norm(s);
    const grow = tol + (s.fill ? 0 : s.width / 2);
    const rx = Math.max(0.5, w / 2 + grow);
    const ry = Math.max(0.5, h / 2 + grow);
    const dx = (p.x - (x + w / 2)) / rx;
    const dy = (p.y - (y + h / 2)) / ry;
    return dx * dx + dy * dy <= 1;
  }
  if (s.type === 'line' || s.type === 'arrow') {
    return distanceToSegment(p, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }) <= s.width / 2 + tol + 2;
  }
  if (s.type === 'pen' || s.type === 'highlighter') {
    const stroke = s.type === 'highlighter' ? s.width * 4 : s.width;
    const limit = stroke / 2 + tol + 2;
    for (let i = 1; i < s.points.length; i++) {
      if (distanceToSegment(p, s.points[i - 1], s.points[i]) <= limit) return true;
    }
    return false;
  }
  return false;
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.0001) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function translateShape(s, dx, dy) {
  if (s.type === 'line' || s.type === 'arrow') {
    s.x1 += dx; s.y1 += dy;
    s.x2 += dx; s.y2 += dy;
  } else if (s.type === 'pen' || s.type === 'highlighter') {
    for (const pt of s.points) { pt.x += dx; pt.y += dy; }
  } else {
    s.x += dx;
    s.y += dy;
  }
}

function constrainLine(x1, y1, x2, y2) {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(y2 - y1, x2 - x1) / step) * step;
  const len = Math.hypot(x2 - x1, y2 - y1);
  return { x: x1 + Math.cos(angle) * len, y: y1 + Math.sin(angle) * len };
}

/* ---------- History ---------- */

function pushHistory(op) {
  flushPendingStyle();
  state.history.push(op);
  state.redo = [];
  state.version++;
  updateChrome();
}

function addShape(s) {
  state.shapes.push(s);
  pushHistory({ kind: 'add', shape: s });
}

function deleteShape(s) {
  const index = state.shapes.indexOf(s);
  if (index === -1) return;
  state.shapes.splice(index, 1);
  if (state.selected === s) state.selected = null;
  pushHistory({ kind: 'delete', shape: s, index });
  syncOptions();
  render();
}

function applyOp(op, forward) {
  if (op.kind === 'add' || op.kind === 'delete') {
    const adding = (op.kind === 'add') === forward;
    const i = state.shapes.indexOf(op.shape);
    if (adding && i === -1) state.shapes.splice(op.index != null ? op.index : state.shapes.length, 0, op.shape);
    if (!adding && i !== -1) state.shapes.splice(i, 1);
  } else if (op.kind === 'move') {
    translateShape(op.shape, forward ? op.dx : -op.dx, forward ? op.dy : -op.dy);
  } else if (op.kind === 'style') {
    Object.assign(op.shape, forward ? op.after : op.before);
  } else if (op.kind === 'clear') {
    state.shapes = forward ? [] : op.prevShapes.slice();
  } else if (op.kind === 'crop') {
    state.image = forward ? op.newImage : op.prevImage;
    state.shapes = forward ? [] : op.prevShapes;
    state.cropRect = null;
    layoutCanvas();
  }
  if (state.selected && !state.shapes.includes(state.selected)) state.selected = null;
}

function undo() {
  flushPendingStyle();
  if (state.textPending) closeTextInput();
  const op = state.history.pop();
  if (!op) return;
  applyOp(op, false);
  state.redo.push(op);
  state.version++;
  afterHistoryChange();
}

function redo() {
  flushPendingStyle();
  if (state.textPending) closeTextInput();
  const op = state.redo.pop();
  if (!op) return;
  applyOp(op, true);
  state.history.push(op);
  state.version++;
  afterHistoryChange();
}

function afterHistoryChange() {
  updateChrome();
  syncOptions();
  render();
}

function clearAnnotations() {
  if (!state.shapes.length) return;
  commitText();
  const prevShapes = state.shapes.slice();
  state.shapes = [];
  state.selected = null;
  const op = { kind: 'clear', prevShapes };
  pushHistory(op);
  syncOptions();
  render();
  toast('Annotations cleared', { undoOp: op });
}

/* ---------- Text ---------- */

function openTextInput(p, existing) {
  state.textPending = existing
    ? { x: existing.x, y: existing.y, color: existing.color, size: existing.size, editing: existing }
    : { x: p.x, y: p.y, color: state.prefs.color, size: state.prefs.fontSize, editing: null };
  textInput.value = existing ? existing.text : '';
  textInput.hidden = false;
  updateTextOverlay();
  syncOptions();
  render();
  const focus = () => {
    textInput.focus({ preventScroll: true });
    if (existing) textInput.select();
  };
  focus();
  // The canvas press can move focus back to the page after this handler; take it again.
  requestAnimationFrame(() => { if (document.activeElement !== textInput && state.textPending) focus(); });
}

function updateTextOverlay() {
  const t = state.textPending;
  if (!t) return;
  textInput.style.color = t.color;
  textInput.style.fontSize = t.size * state.scale + 'px';
  textInput.style.left = Math.round(t.x * state.scale) + 'px';
  textInput.style.top = Math.round(t.y * state.scale) + 'px';
  resizeTextOverlay();
}

function resizeTextOverlay() {
  const t = state.textPending;
  if (!t) return;
  const fsCss = t.size * state.scale;
  measureCtx.font = `${fsCss}px ${TEXT_FONT_FAMILY}`;
  const lines = textInput.value.length ? textInput.value.split('\n') : [''];
  let maxW = 0;
  for (const ln of lines) maxW = Math.max(maxW, measureCtx.measureText(ln).width);
  const lineH = fsCss * 1.2;
  textInput.style.width = Math.max(14, Math.ceil(maxW) + Math.ceil(fsCss * 0.4) + 2) + 'px';
  textInput.style.height = Math.max(Math.ceil(lineH), Math.ceil(lines.length * lineH)) + 2 + 'px';
}

function commitText() {
  const t = state.textPending;
  if (!t) return;
  const value = textInput.value.replace(/\s+$/, '');
  const existing = t.editing;
  closeTextInput();
  if (existing) {
    if (!value) {
      deleteShape(existing);
      return;
    }
    const before = { text: existing.text, color: existing.color, size: existing.size };
    const after = { text: value, color: t.color, size: t.size };
    if (before.text !== after.text || before.color !== after.color || before.size !== after.size) {
      Object.assign(existing, after);
      pushHistory({ kind: 'style', shape: existing, before, after });
    }
    if (state.tool === 'select') state.selected = existing;
  } else if (value) {
    addShape({ type: 'text', text: value, x: t.x, y: t.y, color: t.color, size: t.size });
  }
  syncOptions();
  render();
}

function closeTextInput() {
  textInput.hidden = true;
  textInput.value = '';
  state.textPending = null;
  syncOptions();
  render();
}

/* ---------- Pointer interaction ---------- */

function onPointerDown(e) {
  if (!state.image || e.target === textInput) return;
  if (e.button === 1 || (e.button === 0 && spaceHeld)) {
    e.preventDefault();
    pointer = { kind: 'pan', x: e.clientX, y: e.clientY, left: area.scrollLeft, top: area.scrollTop };
    area.classList.add('is-panning', 'is-dragging');
    area.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  // Ignore presses on the stage's own scrollbars.
  if (e.target === area && (e.offsetX >= area.clientWidth || e.offsetY >= area.clientHeight)) return;
  const p = getPos(e);

  if (state.textPending) {
    commitText();
    return;
  }

  if (state.tool === 'crop') {
    e.preventDefault();
    startCropPointer(p);
    area.setPointerCapture(e.pointerId);
    render();
    return;
  }

  if (state.tool === 'select') {
    const hit = insideCanvas(p) ? hitTestShape(p) : null;
    state.selected = hit;
    syncOptions();
    render();
    if (!hit) return;
    pointer = { kind: 'move', shape: hit, last: p, dx: 0, dy: 0 };
    area.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    return;
  }

  if (!insideCanvas(p)) return;

  if (state.tool === 'text') {
    e.preventDefault();
    openTextInput(p, hitTestShape(p, true));
    return;
  }

  e.preventDefault();
  const prefs = state.prefs;
  const base = { color: prefs.color, width: prefs.width };
  if (state.tool === 'pen' || state.tool === 'highlighter') {
    state.active = { type: state.tool, ...base, points: [p] };
  } else if (state.tool === 'line' || state.tool === 'arrow') {
    state.active = { type: state.tool, ...base, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
  } else if (state.tool === 'rect' || state.tool === 'ellipse') {
    state.active = { type: state.tool, ...base, x: p.x, y: p.y, w: 0, h: 0, fill: !!prefs.fill };
  } else if (state.tool === 'blur') {
    state.active = { type: 'blur', color: '#000', width: 1, x: p.x, y: p.y, w: 0, h: 0, radius: prefs.blurAmt, mode: prefs.blurMode };
  }
  pointer = { kind: 'draw' };
  area.setPointerCapture(e.pointerId);
}

function onPointerMove(e) {
  if (!state.image) return;
  if (!pointer) {
    updateHoverCursor(e);
    return;
  }
  if (pointer.kind === 'pan') {
    area.scrollLeft = pointer.left - (e.clientX - pointer.x);
    area.scrollTop = pointer.top - (e.clientY - pointer.y);
    return;
  }
  const p = getPos(e);
  if (pointer.kind === 'move') {
    const dx = p.x - pointer.last.x;
    const dy = p.y - pointer.last.y;
    pointer.last = p;
    pointer.dx += dx;
    pointer.dy += dy;
    translateShape(pointer.shape, dx, dy);
    renderSoon();
    return;
  }
  if (pointer.kind.startsWith('crop')) {
    moveCropPointer(clampToCanvas(p));
    renderSoon();
    return;
  }
  const a = state.active;
  if (!a) return;
  if (a.type === 'pen' || a.type === 'highlighter') {
    const coalesced = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (coalesced.length > 1) for (const ce of coalesced) a.points.push(getPos(ce));
    else a.points.push(p);
  } else if (a.type === 'line' || a.type === 'arrow') {
    const end = e.shiftKey ? constrainLine(a.x1, a.y1, p.x, p.y) : p;
    a.x2 = end.x;
    a.y2 = end.y;
  } else {
    let w = p.x - a.x;
    let h = p.y - a.y;
    if (e.shiftKey) {
      const size = Math.max(Math.abs(w), Math.abs(h));
      w = Math.sign(w || 1) * size;
      h = Math.sign(h || 1) * size;
    }
    a.w = w;
    a.h = h;
  }
  renderSoon();
}

function onPointerUp() {
  if (!pointer) return;
  const done = pointer;
  pointer = null;
  if (done.kind === 'pan') {
    area.classList.remove('is-dragging');
    if (!spaceHeld) area.classList.remove('is-panning');
    return;
  }
  if (done.kind === 'move') {
    canvas.style.cursor = '';
    if (done.dx || done.dy) pushHistory({ kind: 'move', shape: done.shape, dx: done.dx, dy: done.dy });
    render();
    return;
  }
  if (done.kind.startsWith('crop')) {
    if (state.cropRect) {
      state.cropRect = norm(state.cropRect);
      if (state.cropRect.w < 4 || state.cropRect.h < 4) state.cropRect = null;
    }
    updateCropBar();
    render();
    return;
  }
  const a = state.active;
  state.active = null;
  if (a && !isDegenerate(a)) addShape(a);
  render();
}

function isDegenerate(a) {
  if (a.type === 'pen' || a.type === 'highlighter') return a.points.length < 2;
  if (a.type === 'line' || a.type === 'arrow') return Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 2;
  return Math.abs(a.w) < 2 || Math.abs(a.h) < 2;
}

function updateHoverCursor(e) {
  if (spaceHeld) return;
  const p = getPos(e);
  if (state.tool === 'select') {
    canvas.style.cursor = insideCanvas(p) && hitTestShape(p) ? 'move' : '';
  } else if (state.tool === 'text') {
    canvas.style.cursor = hitTestShape(p, true) ? 'pointer' : '';
  } else if (state.tool === 'crop') {
    const mode = cropHitMode(p);
    const cursor = { move: 'move', l: 'ew-resize', r: 'ew-resize', t: 'ns-resize', b: 'ns-resize', lt: 'nwse-resize', rb: 'nwse-resize', rt: 'nesw-resize', lb: 'nesw-resize' }[mode];
    canvas.style.cursor = cursor || 'crosshair';
  }
}

/* ---------- Crop ---------- */

function cropHitMode(p) {
  if (!state.cropRect) return null;
  const r = norm(state.cropRect);
  const tol = 10 * screenPx();
  const inX = p.x > r.x - tol && p.x < r.x + r.w + tol;
  const inY = p.y > r.y - tol && p.y < r.y + r.h + tol;
  let mode = '';
  if (inY && Math.abs(p.x - r.x) < tol) mode += 'l';
  else if (inY && Math.abs(p.x - (r.x + r.w)) < tol) mode += 'r';
  if (inX && Math.abs(p.y - r.y) < tol) mode += 't';
  else if (inX && Math.abs(p.y - (r.y + r.h)) < tol) mode += 'b';
  if (mode) return mode;
  if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return 'move';
  return null;
}

function startCropPointer(p) {
  const mode = cropHitMode(p);
  const c = clampToCanvas(p);
  if (mode === 'move') {
    pointer = { kind: 'crop-move', start: c, rect: { ...state.cropRect } };
  } else if (mode) {
    const r = norm(state.cropRect);
    pointer = { kind: 'crop-resize', edges: mode, x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h };
  } else {
    state.cropRect = { x: c.x, y: c.y, w: 0, h: 0 };
    pointer = { kind: 'crop-new' };
  }
}

function moveCropPointer(p) {
  if (pointer.kind === 'crop-new') {
    state.cropRect.w = p.x - state.cropRect.x;
    state.cropRect.h = p.y - state.cropRect.y;
  } else if (pointer.kind === 'crop-move') {
    const r = pointer.rect;
    const x = Math.max(0, Math.min(canvas.width - r.w, r.x + p.x - pointer.start.x));
    const y = Math.max(0, Math.min(canvas.height - r.h, r.y + p.y - pointer.start.y));
    state.cropRect = { x, y, w: r.w, h: r.h };
  } else {
    const q = pointer;
    let { x1, y1, x2, y2 } = q;
    if (q.edges.includes('l')) x1 = p.x;
    if (q.edges.includes('r')) x2 = p.x;
    if (q.edges.includes('t')) y1 = p.y;
    if (q.edges.includes('b')) y2 = p.y;
    state.cropRect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }
  updateCropBar();
}

function updateCropBar() {
  const r = state.cropRect && norm(state.cropRect);
  const valid = !!r && r.w >= 4 && r.h >= 4;
  $('cropApply').disabled = !valid;
  $('cropSize').textContent = valid
    ? `${Math.round(r.w)} × ${Math.round(r.h)} px`
    : 'Drag to choose the area to keep';
}

let cropInProgress = false;

function applyCrop() {
  const r = state.cropRect && norm(state.cropRect);
  // Encoding is async; a second Enter or click during it must not crop twice.
  if (cropInProgress || !r || r.w < 4 || r.h < 4) return;
  cropInProgress = true;
  $('cropApply').disabled = true;
  const done = () => { cropInProgress = false; updateCropBar(); };
  const x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h);
  const cropped = document.createElement('canvas');
  cropped.width = w;
  cropped.height = h;
  cropped.getContext('2d').drawImage(bakeFinal(), x, y, w, h, 0, 0, w, h);
  cropped.toBlob(blob => {
    if (!blob) { done(); toast('Crop failed. Try a smaller area.', { error: true }); return; }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); done(); toast('Crop failed. Try a smaller area.', { error: true }); };
    img.onload = () => {
      URL.revokeObjectURL(url);
      done();
      const op = { kind: 'crop', prevImage: state.image, prevShapes: state.shapes, newImage: img };
      state.selected = null;
      applyOp(op, true);
      pushHistory(op);
      setTool('select');
      render();
      toast(`Cropped to ${w} × ${h} px`, { undoOp: op });
    };
    img.src = url;
  }, 'image/png');
}

function cancelCrop() {
  state.cropRect = null;
  setTool('select');
}

/* ---------- Tools and options ---------- */

function setTool(tool) {
  if (state.textPending) commitText();
  if (state.tool === 'crop' && tool !== 'crop') state.cropRect = null;
  if (tool !== 'select') state.selected = null;
  state.tool = tool;
  document.querySelectorAll('[data-tool]').forEach(b => {
    const on = b.dataset.tool === tool;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  canvas.className = `tool-${tool}`;
  canvas.style.cursor = '';
  optionsBar.hidden = tool === 'crop';
  cropBar.hidden = tool !== 'crop';
  if (tool === 'crop') updateCropBar();
  syncOptions();
  render();
}

function optionTarget() {
  if (state.textPending) return { kind: 'text', obj: state.textPending };
  if (state.tool === 'select' && state.selected) return { kind: TOOL_KIND[state.selected.type], obj: state.selected, shape: state.selected };
  return { kind: TOOL_KIND[state.tool] || null, obj: null };
}

function readOption(target, name) {
  return target.obj ? target.obj[SHAPE_KEY[name]] : state.prefs[name];
}

function visibleOptions(target) {
  const filled = !!readOption(target, 'fill');
  const list = {
    stroke: ['color', 'width'],
    shape: filled ? ['color', 'fill'] : ['color', 'fill', 'width'],
    text: ['color', 'fontSize'],
    blur: readOption(target, 'blurMode') === 'solid' ? ['blurMode'] : ['blurMode', 'blurAmt', 'blurWarning']
  }[target.kind] || ['hint'];
  return target.shape ? [...list, 'delete'] : list;
}

function syncOptions() {
  const target = optionTarget();
  const shown = new Set(visibleOptions(target));
  let first = true;
  optionsBar.querySelectorAll('[data-opt]').forEach(el => {
    el.hidden = !shown.has(el.dataset.opt);
    el.classList.toggle('has-divider', !el.hidden && !first);
    if (!el.hidden) first = false;
  });

  const color = readOption(target, 'color') || state.prefs.color;
  let matched = false;
  document.querySelectorAll('#swatches button').forEach(b => {
    const on = b.dataset.color.toLowerCase() === String(color).toLowerCase();
    matched = matched || on;
    b.setAttribute('aria-checked', String(on));
  });
  $('color').value = color;
  const custom = $('color').closest('.custom-color');
  custom.style.setProperty('--custom', color);
  custom.classList.toggle('is-active', !matched);

  setRange('width', 'widthVal', readOption(target, 'width'));
  setRange('fontSize', 'fontSizeVal', readOption(target, 'fontSize'));
  setRange('blurAmt', 'blurVal', readOption(target, 'blurAmt'));

  const fill = !!readOption(target, 'fill');
  document.querySelectorAll('[data-fill]').forEach(b => b.setAttribute('aria-checked', String((b.dataset.fill === 'true') === fill)));
  const mode = readOption(target, 'blurMode') || 'blur';
  document.querySelectorAll('[data-blur-mode]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.blurMode === mode)));

  $('optHint').textContent = state.shapes.length
    ? 'Click an annotation to select it. Double-click text to edit.'
    : 'Pick a tool on the left to start marking up.';
}

function setRange(inputId, outputId, value) {
  if (value == null) return;
  $(inputId).value = value;
  $(outputId).textContent = value;
}

// Live changes (slider drags) update the target immediately; the history entry is written once on commit.
function setOption(name, value, live) {
  const target = optionTarget();
  state.prefs[name] = value;
  savePrefs();
  if (target.shape) {
    const key = SHAPE_KEY[name];
    if (!pendingStyle || pendingStyle.shape !== target.shape || pendingStyle.key !== key) {
      commitPendingStyle();
      pendingStyle = { shape: target.shape, key, before: target.shape[key] };
    }
    target.shape[key] = value;
    if (!live) commitPendingStyle();
  } else if (target.obj) {
    target.obj[SHAPE_KEY[name]] = value;
    updateTextOverlay();
    requestAnimationFrame(() => textInput.focus());
  }
  syncOptions();
  renderSoon();
}

function commitPendingStyle() {
  const p = pendingStyle;
  pendingStyle = null;
  if (!p) return;
  const after = p.shape[p.key];
  if (after === p.before) return;
  pushHistory({ kind: 'style', shape: p.shape, before: { [p.key]: p.before }, after: { [p.key]: after } });
}

// Writes any pending style edit to history now, so it lands before the next history change.
function flushPendingStyle() {
  clearTimeout(adjustSize.timer);
  commitPendingStyle();
}

function adjustSize(dir) {
  const target = optionTarget();
  if (target.kind === 'text') {
    const cur = readOption(target, 'fontSize');
    setOption('fontSize', clamp(cur + dir * Math.max(1, Math.round(cur * 0.1)), 8, 160), true);
  } else if (target.kind === 'blur' && readOption(target, 'blurMode') !== 'solid') {
    setOption('blurAmt', clamp(readOption(target, 'blurAmt') + dir, MIN_BLUR, 40), true);
  } else if (target.kind === 'stroke' || target.kind === 'shape') {
    setOption('width', clamp(readOption(target, 'width') + dir, 1, 40), true);
  } else {
    return;
  }
  clearTimeout(adjustSize.timer);
  adjustSize.timer = setTimeout(commitPendingStyle, 500);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function nudgeSelection(dx, dy) {
  const s = state.selected;
  if (!s) return;
  translateShape(s, dx, dy);
  const last = state.history[state.history.length - 1];
  const now = Date.now();
  if (last && last.kind === 'move' && last.shape === s && last.nudgedAt && now - last.nudgedAt < 800 && !state.redo.length) {
    last.dx += dx;
    last.dy += dy;
    last.nudgedAt = now;
    state.version++;
  } else {
    pushHistory({ kind: 'move', shape: s, dx, dy, nudgedAt: now });
  }
  render();
}

/* ---------- App chrome ---------- */

function updateChrome() {
  $('undo').disabled = !state.history.length;
  $('redo').disabled = !state.redo.length;
  $('clear').disabled = !state.shapes.length;
  refreshToastUndo();
  $('zoomValue').textContent = `${Math.round(state.scale * 100)}%`;
  $('meta').textContent = state.image ? `${canvas.width} × ${canvas.height}` : '';
}

function toast(message, opts = {}) {
  const host = $('toasts');
  while (host.children.length > 2) host.firstChild.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (opts.error ? ' is-error' : '');
  el.style.pointerEvents = 'auto';
  el.innerHTML = `<svg><use href="#${opts.error ? 'i-alert' : 'i-check'}"/></svg>`;
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  if (opts.undoOp) {
    const btn = document.createElement('button');
    btn.className = 'btn toast-undo';
    btn.style.height = '26px';
    btn.style.padding = '0 10px';
    btn.style.marginLeft = '6px';
    btn.textContent = 'Undo';
    btn.undoOp = opts.undoOp;
    btn.addEventListener('click', () => {
      if (state.history[state.history.length - 1] === opts.undoOp) undo();
      dismiss();
    });
    el.appendChild(btn);
  }
  host.appendChild(el);
  const dismiss = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400);
  };
  setTimeout(dismiss, opts.undoOp ? 5000 : opts.error ? 4500 : 2600);
}

// A toast's Undo applies only to the action it announced. Once any other history change
// happens, that action is no longer the latest one, so the button is removed.
function refreshToastUndo() {
  const latest = state.history[state.history.length - 1];
  document.querySelectorAll('.toast-undo').forEach(btn => { if (btn.undoOp !== latest) btn.remove(); });
}

function formatKeys(keys) {
  return keys.split(' ').map(k => IS_MAC ? ({ Ctrl: '⌘', Alt: '⌥', Shift: '⇧' }[k] || k) : k);
}

function applyPlatformKeys() {
  if (!IS_MAC) return;
  document.querySelectorAll('kbd').forEach(k => { k.textContent = formatKeys(k.textContent)[0]; });
}

function bindTooltips() {
  const tip = $('tooltip');
  let timer = null;
  let current = null;
  const hide = () => { clearTimeout(timer); tip.hidden = true; current = null; };
  const show = (el) => {
    tip.replaceChildren();
    const label = document.createElement('span');
    label.textContent = el.dataset.tip;
    tip.appendChild(label);
    if (el.dataset.keys) {
      const keys = document.createElement('span');
      keys.className = 'keys';
      for (const k of formatKeys(el.dataset.keys)) {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        keys.appendChild(kbd);
      }
      tip.appendChild(keys);
    }
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let x, y;
    if (el.closest('.rail')) { x = r.right + 10; y = r.top + r.height / 2 - t.height / 2; }
    else if (el.closest('.dock')) { x = r.left + r.width / 2 - t.width / 2; y = r.top - t.height - 10; }
    else { x = r.left + r.width / 2 - t.width / 2; y = r.bottom + 8; }
    tip.style.left = clamp(x, 6, innerWidth - t.width - 6) + 'px';
    tip.style.top = clamp(y, 6, innerHeight - t.height - 6) + 'px';
  };
  const schedule = (el, delay) => {
    if (el === current) return;
    hide();
    current = el;
    timer = setTimeout(() => show(el), delay);
  };
  document.addEventListener('pointerover', e => {
    const el = e.target.closest('[data-tip]');
    if (el) schedule(el, tip.hidden ? 450 : 0);
    else if (current) hide();
  });
  document.addEventListener('focusin', e => {
    const el = e.target.closest('[data-tip]');
    if (el && el.matches(':focus-visible')) schedule(el, 0);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
}

/* ---------- Export ---------- */

function bakeFinal() {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const octx = out.getContext('2d');
  octx.drawImage(state.image, 0, 0);
  drawAllShapes(octx);
  return out;
}

function finalBlob() {
  commitText();
  return new Promise(resolve => bakeFinal().toBlob(resolve, 'image/png'));
}

function fileName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `snapnotate-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
}

// Encoding a large capture takes a moment; block repeat clicks and show progress meanwhile.
async function withBusy(buttonId, fn) {
  const btn = $(buttonId);
  if (!state.image || btn.getAttribute('aria-busy') === 'true') return;
  btn.setAttribute('aria-busy', 'true');
  try { await fn(); } finally { btn.removeAttribute('aria-busy'); }
}

function exportPng() { return withBusy('export', exportPngNow); }
function copyToClipboard() { return withBusy('copy', copyNow); }

async function exportPngNow() {
  const blob = await finalBlob();
  if (!blob) { toast('Could not create the PNG. The image may be too large.', { error: true }); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const name = fileName();
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  state.savedVersion = state.version;
  deleteOwnCapture().catch(() => {});
  toast(`Downloaded ${name}`);
}

async function copyNow() {
  const blob = await finalBlob();
  if (!blob) { toast('Could not create the image. It may be too large.', { error: true }); return; }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    state.savedVersion = state.version;
    deleteOwnCapture().catch(() => {});
    toast('Copied to clipboard');
  } catch (e) {
    toast(`Copy failed: ${errorText(e)}`, { error: true });
  }
}

async function discardCapture() {
  try { await deleteOwnCapture(); } catch (_) {}
  skipUnloadWarning = true;
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab && tab.id != null) { await chrome.tabs.remove(tab.id); return; }
  } catch (_) {}
  window.close();
}

/* ---------- Paste and drop (empty state) ---------- */

async function openExternalImage(file) {
  if (!file || !file.type.startsWith('image/')) {
    toast('That file is not an image. Use PNG, JPEG, WebP or GIF.', { error: true });
    return;
  }
  try {
    await loadImageBlob(file);
    state.shapes = [];
    state.history = [];
    state.redo = [];
    state.version = state.savedVersion = 0;
    updateChrome();
    const tabId = await currentTabId();
    state.captureTs = Date.now();
    idbPut(IDB_KEY, { blob: file, ts: state.captureTs, tabId }).catch(() => {});
  } catch (_) {
    toast('Could not open that image.', { error: true });
  }
}

/* ---------- Bindings ---------- */

function bindUI() {
  document.querySelectorAll('[data-tool]').forEach(btn => btn.addEventListener('click', () => setTool(btn.dataset.tool)));

  document.querySelectorAll('#swatches button').forEach(btn => btn.addEventListener('click', () => setOption('color', btn.dataset.color)));
  $('color').addEventListener('input', e => setOption('color', e.target.value, true));
  $('color').addEventListener('change', commitPendingStyle);

  for (const [id, name] of [['width', 'width'], ['fontSize', 'fontSize'], ['blurAmt', 'blurAmt']]) {
    $(id).addEventListener('input', e => setOption(name, +e.target.value, true));
    $(id).addEventListener('change', commitPendingStyle);
  }
  document.querySelectorAll('[data-fill]').forEach(b => b.addEventListener('click', () => setOption('fill', b.dataset.fill === 'true')));
  document.querySelectorAll('[data-blur-mode]').forEach(b => b.addEventListener('click', () => setOption('blurMode', b.dataset.blurMode)));
  $('deleteSelected').addEventListener('click', () => state.selected && deleteShape(state.selected));

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('clear').addEventListener('click', clearAnnotations);
  $('zoomIn').addEventListener('click', () => zoomStep(1));
  $('zoomOut').addEventListener('click', () => zoomStep(-1));
  $('zoomValue').addEventListener('click', zoomActual);
  $('zoomFit').addEventListener('click', zoomFit);
  $('export').addEventListener('click', exportPng);
  $('copy').addEventListener('click', copyToClipboard);
  $('help').addEventListener('click', () => $('helpDialog').showModal());
  $('discard').addEventListener('click', () => {
    if (!state.image) { discardCapture(); return; }
    $('discardDialog').showModal();
  });
  $('discardDialog').addEventListener('close', () => {
    if ($('discardDialog').returnValue === 'discard') discardCapture();
  });
  $('cropApply').addEventListener('click', applyCrop);
  $('cropCancel').addEventListener('click', cancelCrop);

  textInput.addEventListener('input', resizeTextOverlay);
  textInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeTextInput(); }
  });

  area.addEventListener('pointerdown', onPointerDown);
  area.addEventListener('pointermove', onPointerMove);
  area.addEventListener('pointerup', onPointerUp);
  area.addEventListener('pointercancel', onPointerUp);
  area.addEventListener('dblclick', e => {
    // A double-click inside the open text editor selects a word; it must not reopen the editor.
    if (state.tool !== 'select' || !state.image || e.target === textInput || state.textPending) return;
    const hit = hitTestShape(getPos(e), true);
    if (hit) { state.selected = null; openTextInput(null, hit); }
  });
  area.addEventListener('wheel', e => {
    if (!state.image) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setScale(state.scale * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    } else if (e.altKey) {
      e.preventDefault();
      adjustSize(e.deltaY < 0 ? 1 : -1);
    }
  }, { passive: false });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', e => {
    if (e.code !== 'Space' || !spaceHeld) return;
    spaceHeld = false;
    if (!pointer || pointer.kind !== 'pan') area.classList.remove('is-panning');
    if (!isTypingTarget(e.target)) e.preventDefault();
  });
  window.addEventListener('blur', () => { spaceHeld = false; area.classList.remove('is-panning'); });

  window.addEventListener('resize', () => {
    if (!state.image) return;
    if (state.fitMode) fitToStage();
    render();
  });

  window.addEventListener('beforeunload', e => {
    if (skipUnloadWarning || !state.image || state.version === state.savedVersion || !state.shapes.length) return;
    e.preventDefault();
    e.returnValue = '';
  });

  document.addEventListener('paste', e => {
    if (!document.body.classList.contains('is-empty')) return;
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); openExternalImage(item.getAsFile()); }
    else toast('The clipboard has no image. Copy a screenshot first.', { error: true });
  });
  const empty = $('empty');
  document.addEventListener('dragover', e => {
    if (!document.body.classList.contains('is-empty')) return;
    e.preventDefault();
    empty.classList.add('is-dragover');
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) empty.classList.remove('is-dragover'); });
  document.addEventListener('drop', e => {
    if (!document.body.classList.contains('is-empty')) return;
    e.preventDefault();
    empty.classList.remove('is-dragover');
    openExternalImage(e.dataTransfer.files[0]);
  });

  bindTooltips();
}

function isTypingTarget(el) {
  return el === textInput || (el && (el.isContentEditable || (el.tagName === 'INPUT' && !['range', 'color', 'button'].includes(el.type))));
}

// Shortcut letters use the typed character on Latin layouts (so AZERTY "A" is the arrow tool).
// On other layouts (Cyrillic, Greek, Hebrew and similar) the character is not a Latin letter,
// so the physical key position from e.code is used instead.
const CODE_KEYS = { BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', NumpadAdd: '+', NumpadSubtract: '-' };

function shortcutKey(e) {
  const typed = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // ASCII characters (including symbols such as ";" on Colemak or Dvorak) and named keys are
  // used as typed. Only a non-Latin character or an unknown key falls back to the key position.
  const nonLatin = (typed.length === 1 && typed.charCodeAt(0) > 127) || typed === 'Dead' || typed === 'Unidentified';
  if (!nonLatin) return typed;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if (/^(Digit|Numpad)[0-9]$/.test(e.code)) return e.code.slice(-1);
  return CODE_KEYS[e.code] || typed;
}

// Records which controls got focus from the keyboard (Tab, arrows) and not from a pointer.
const keyboardFocused = new WeakSet();
let lastInputWasKeyboard = false;
window.addEventListener('keydown', () => { lastInputWasKeyboard = true; }, true);
window.addEventListener('pointerdown', () => { lastInputWasKeyboard = false; }, true);
document.addEventListener('focusin', e => {
  if (lastInputWasKeyboard) keyboardFocused.add(e.target);
  else keyboardFocused.delete(e.target);
});

function onKeyDown(e) {
  if (document.querySelector('dialog[open]')) return;
  if (e.target === textInput) return;
  if (isTypingTarget(e.target)) return;
  // Keys that compose text (an IME, or AltGr, which Windows reports as Ctrl+Alt) are never shortcuts.
  if (e.isComposing || e.key === 'Process' || e.getModifierState('AltGraph') || (e.ctrlKey && e.altKey)) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = shortcutKey(e);

  // Space and Enter activate a control that received focus from the keyboard.
  // A control focused by a click does not take them, so Space still pans after a button click.
  if (keyboardFocused.has(e.target) && (e.code === 'Space' || e.key === 'Enter')) return;

  if (e.code === 'Space' && !mod) {
    e.preventDefault();
    if (!spaceHeld && state.image) { spaceHeld = true; area.classList.add('is-panning'); }
    return;
  }

  if (mod) {
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    else if (key === 's') { e.preventDefault(); exportPng(); }
    else if (key === 'c' && !String(window.getSelection())) { e.preventDefault(); copyToClipboard(); }
    else if (key === '0') { e.preventDefault(); zoomFit(); }
    else if (key === '1') { e.preventDefault(); zoomActual(); }
    else if (key === '=' || key === '+') { e.preventDefault(); zoomStep(1); }
    else if (key === '-' || key === '_') { e.preventDefault(); zoomStep(-1); }
    return;
  }
  if (!state.image || e.altKey) return;

  const onSlider = e.target && e.target.type === 'range';
  if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) { e.preventDefault(); $('helpDialog').showModal(); return; }
  if (TOOL_KEYS[key] && !e.shiftKey) { e.preventDefault(); setTool(TOOL_KEYS[key]); return; }
  if (key === 'f') {
    const kind = optionTarget().kind;
    if (kind === 'shape') setOption('fill', !readOption(optionTarget(), 'fill'));
    return;
  }
  if (key === '[' || key === ']') { e.preventDefault(); adjustSize(key === ']' ? 1 : -1); return; }

  if (e.key === 'Escape') {
    if (state.tool === 'crop') {
      if (state.cropRect) { state.cropRect = null; updateCropBar(); render(); }
      else cancelCrop();
    } else if (state.selected) {
      state.selected = null;
      syncOptions();
      render();
    } else if (state.tool !== 'select') {
      setTool('select');
    }
    return;
  }
  if (e.key === 'Enter' && state.tool === 'crop') { e.preventDefault(); applyCrop(); return; }

  if (state.selected && state.tool === 'select') {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteShape(state.selected); return; }
    const step = (e.shiftKey ? 10 : 1) * Math.max(1, screenPx());
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key] && !onSlider) { e.preventDefault(); nudgeSelection(...moves[e.key]); }
  }
}
