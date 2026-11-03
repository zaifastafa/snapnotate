const STORAGE_KEY = 'snapnotate.captured';
const IDB_NAME = 'snapnotate';
const IDB_VERSION = 1;
const IDB_STORE = 'captures';
const IDB_KEY = 'current';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbDelete(key) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const state = {
  image: null,
  shapes: [],
  history: [],
  redo: [],
  active: null,
  tool: 'select',
  color: '#ef4444',
  width: 4,
  fontSize: 22,
  blurAmt: 12,
  fitScale: 1,
  zoom: 1,
  baseScale: 1,
  cropRect: null,
  textPending: null
};

let dragShape = null;
let dragLast = null;
let dragTotal = null;
const measureCtx = document.createElement('canvas').getContext('2d');

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const meta = document.getElementById('meta');
const cropBar = document.getElementById('cropBar');
const textInput = document.getElementById('textInput');
const TEXT_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

init();

async function init() {
  applyToolUI('select');
  let data;
  try {
    data = await idbGet(IDB_KEY);
  } catch (e) {
    showFatal(`Could not read capture from storage: ${e && e.message || e}`);
    return;
  }
  if (data && data.error) {
    showFatal(data.error);
    return;
  }
  if (!data || !data.blob) {
    showFatal('No capture found. Open the popup and grab a screenshot first.');
    return;
  }
  bindUI();
  const url = URL.createObjectURL(data.blob);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    state.image = img;
    layoutCanvas();
    render();
    updateMeta();
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showFatal('Failed to load capture.');
  };
  img.src = url;
}

function showFatal(message) {
  while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  const div = document.createElement('div');
  div.style.cssText = 'padding:40px;font:16px system-ui;color:#cbd5e1';
  div.textContent = message;
  document.body.appendChild(div);
}

function layoutCanvas() {
  canvas.width = state.image.naturalWidth;
  canvas.height = state.image.naturalHeight;
  fitCanvas();
}

function fitCanvas() {
  const area = document.getElementById('canvasArea').getBoundingClientRect();
  const padding = 48;
  const maxW = area.width - padding;
  const maxH = area.height - padding;
  state.fitScale = Math.min(1, maxW / canvas.width, maxH / canvas.height);
  applyScale();
}

function applyScale() {
  state.baseScale = state.fitScale * state.zoom;
  canvas.style.width = Math.round(canvas.width * state.baseScale) + 'px';
  canvas.style.height = Math.round(canvas.height * state.baseScale) + 'px';
}

function updateMeta() {
  meta.textContent = `${canvas.width} x ${canvas.height} px - ${(state.baseScale * 100).toFixed(0)}% view`;
}

const ANNOTATION_TOOLS = new Set(['pen', 'highlighter', 'line', 'arrow', 'rect', 'rect-fill', 'ellipse', 'ellipse-fill', 'text', 'blur']);

function isAnnotationTool(tool) {
  return ANNOTATION_TOOLS.has(tool);
}

function adjustToolSize(dir) {
  if (state.tool === 'text') {
    const next = Math.max(8, Math.min(160, state.fontSize + dir * 2));
    state.fontSize = next;
    document.getElementById('fontSize').value = next;
    if (!textInput.hidden) updateTextOverlay();
    flashMeta(`Font size: ${next}`);
  } else if (state.tool === 'blur') {
    const next = Math.max(2, Math.min(40, state.blurAmt + dir));
    state.blurAmt = next;
    document.getElementById('blurAmt').value = next;
    document.getElementById('blurVal').textContent = next;
    flashMeta(`Blur: ${next}`);
  } else {
    const next = Math.max(1, Math.min(40, state.width + dir));
    state.width = next;
    document.getElementById('width').value = next;
    document.getElementById('widthVal').textContent = next;
    flashMeta(`Width: ${next}`);
  }
}

function setZoom(nextZoom, anchorClientX, anchorClientY) {
  const area = document.getElementById('canvasArea');
  const prevScale = state.baseScale;
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
  if (clamped === state.zoom) return;

  const rect = canvas.getBoundingClientRect();
  const cx = anchorClientX != null ? anchorClientX : rect.left + rect.width / 2;
  const cy = anchorClientY != null ? anchorClientY : rect.top + rect.height / 2;
  const imgX = (cx - rect.left) / prevScale;
  const imgY = (cy - rect.top) / prevScale;

  state.zoom = clamped;
  applyScale();

  const newRect = canvas.getBoundingClientRect();
  const newCx = newRect.left + imgX * state.baseScale;
  const newCy = newRect.top + imgY * state.baseScale;
  area.scrollLeft += newCx - cx;
  area.scrollTop += newCy - cy;

  updateMeta();
}

function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state.image, 0, 0);
  drawAllShapes(ctx);
  if (state.active) drawShape(ctx, state.active);
  if (state.cropRect) drawCropOverlay();
}

function drawAllShapes(c) {
  for (const s of state.shapes) if (s.type !== 'text') drawShape(c, s);
  for (const s of state.shapes) if (s.type === 'text') drawShape(c, s);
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
    c.font = `${s.size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    c.textBaseline = 'top';
    const lines = String(s.text).split('\n');
    let y = s.y;
    for (const ln of lines) {
      c.fillText(ln, s.x, y);
      y += s.size * 1.2;
    }
  } else if (s.type === 'blur') {
    drawBlurRegion(c, s);
  }
  c.restore();
}

function strokePath(c, pts) {
  if (!pts.length) return;
  c.beginPath();
  c.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
  c.stroke();
}

function drawArrow(c, x1, y1, x2, y2, w) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const head = Math.max(12, w * 3.5);
  const angle = Math.atan2(dy, dx);
  const bx = x2 - head * Math.cos(angle);
  const by = y2 - head * Math.sin(angle);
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
  let x = s.x, y = s.y, w = s.w, h = s.h;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  return { x, y, w, h };
}

function drawBlurRegion(c, s) {
  const { x, y, w, h } = norm(s);
  if (w < 2 || h < 2) return;
  const off = document.createElement('canvas');
  const pad = (s.radius || 12) * 2;
  off.width = w + pad * 2;
  off.height = h + pad * 2;
  const octx = off.getContext('2d');
  octx.filter = `blur(${s.radius || 12}px)`;
  const sx = Math.max(0, x - pad);
  const sy = Math.max(0, y - pad);
  const sw = w + pad * 2;
  const sh = h + pad * 2;
  octx.drawImage(state.image, sx, sy, sw, sh, 0, 0, sw, sh);
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.drawImage(off, x - pad, y - pad);
  c.restore();
}

function drawCropOverlay() {
  const { x, y, w, h } = norm(state.cropRect);
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.beginPath();
  ctx.rect(0, 0, canvas.width, canvas.height);
  if (w > 0 && h > 0) ctx.rect(x, y, w, h);
  ctx.fill('evenodd');
  if (w > 0 && h > 0) {
    const px = 1 / Math.max(state.baseScale, 0.0001);
    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([6 * px, 4 * px]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.fillStyle = '#5eead4';
    const handle = 6 * px;
    const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
    for (const [hx, hy] of corners) ctx.fillRect(hx - handle / 2, hy - handle / 2, handle, handle);
    const label = `${Math.round(w)} x ${Math.round(h)}`;
    const fontPx = 12 * px;
    ctx.font = `${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const metrics = ctx.measureText(label);
    const padX = 6 * px, padY = 4 * px;
    const lw = metrics.width + padX * 2;
    const lh = fontPx + padY * 2;
    let lx = x + w + 8 * px;
    let ly = y + h + 8 * px;
    if (lx + lw > canvas.width) lx = x + w - lw;
    if (ly + lh > canvas.height) ly = y + h - lh - 8 * px;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(lx, ly, lw, lh);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'top';
    ctx.fillText(label, lx + padX, ly + padY);
  }
  ctx.restore();
}

function getPos(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / state.baseScale,
    y: (e.clientY - r.top) / state.baseScale
  };
}

function clampToCanvas(p) {
  return {
    x: Math.max(0, Math.min(canvas.width, p.x)),
    y: Math.max(0, Math.min(canvas.height, p.y))
  };
}

let drawing = false;
let cropDragging = false;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (state.tool === 'crop') return;
  if (state.tool === 'select') {
    const p = getPos(e);
    const s = hitTestShape(p);
    if (!s) return;
    drawing = true;
    canvas.setPointerCapture(e.pointerId);
    dragShape = s;
    dragLast = { x: p.x, y: p.y };
    dragTotal = { dx: 0, dy: 0 };
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (state.tool === 'text') {
    openTextInput(e);
    return;
  }
  drawing = true;
  canvas.setPointerCapture(e.pointerId);
  const p = getPos(e);
  if (state.tool === 'pen' || state.tool === 'highlighter') {
    state.active = { type: state.tool, color: state.color, width: state.width, points: [p] };
  } else if (state.tool === 'line' || state.tool === 'arrow') {
    state.active = { type: state.tool, color: state.color, width: state.width, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
  } else if (state.tool === 'rect' || state.tool === 'rect-fill') {
    state.active = { type: 'rect', color: state.color, width: state.width, x: p.x, y: p.y, w: 0, h: 0, fill: state.tool === 'rect-fill' };
  } else if (state.tool === 'ellipse' || state.tool === 'ellipse-fill') {
    state.active = { type: 'ellipse', color: state.color, width: state.width, x: p.x, y: p.y, w: 0, h: 0, fill: state.tool === 'ellipse-fill' };
  } else if (state.tool === 'blur') {
    state.active = { type: 'blur', color: '#000', width: 1, x: p.x, y: p.y, w: 0, h: 0, radius: state.blurAmt };
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!drawing && state.tool === 'select') {
    const p = getPos(e);
    const hit = hitTestShape(p);
    canvas.style.cursor = hit ? 'grab' : '';
    return;
  }
  if (!drawing) return;
  const p = getPos(e);
  if (dragShape) {
    const dx = p.x - dragLast.x;
    const dy = p.y - dragLast.y;
    dragLast = { x: p.x, y: p.y };
    dragTotal.dx += dx;
    dragTotal.dy += dy;
    translateShape(dragShape, dx, dy);
    render();
    return;
  }
  const a = state.active;
  if (!a) return;
  if (a.type === 'pen' || a.type === 'highlighter') a.points.push(p);
  else if (a.type === 'line' || a.type === 'arrow') { a.x2 = p.x; a.y2 = p.y; }
  else if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'blur') { a.w = p.x - a.x; a.h = p.y - a.y; }
  render();
});

canvas.addEventListener('pointerup', () => {
  if (!drawing) return;
  drawing = false;
  if (dragShape) {
    if (dragTotal.dx !== 0 || dragTotal.dy !== 0) {
      state.history.push({
        kind: 'move',
        shape: dragShape,
        dx: dragTotal.dx,
        dy: dragTotal.dy
      });
      state.redo = [];
    }
    dragShape = null;
    dragLast = null;
    dragTotal = null;
    canvas.style.cursor = '';
    render();
    return;
  }
  const a = state.active;
  if (!a) return;
  let drop = false;
  if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'blur') {
    if (Math.abs(a.w) < 2 || Math.abs(a.h) < 2) drop = true;
  } else if (a.type === 'line' || a.type === 'arrow') {
    if (Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 2) drop = true;
  } else if (a.type === 'pen' || a.type === 'highlighter') {
    if (a.points.length < 2) drop = true;
  }
  if (!drop) {
    addShape(a);
  }
  state.active = null;
  render();
});

function addShape(s) {
  state.shapes.push(s);
  state.history.push({ kind: 'add', shape: s });
  state.redo = [];
}

function textBounds(s) {
  measureCtx.font = `${s.size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const lines = String(s.text).split('\n');
  let maxW = 0;
  for (const ln of lines) maxW = Math.max(maxW, measureCtx.measureText(ln).width);
  const lineH = s.size * 1.2;
  return { x: s.x, y: s.y, w: Math.max(maxW, 8), h: Math.max(lines.length * lineH, s.size) };
}

function hitTestShape(p) {
  for (let i = state.shapes.length - 1; i >= 0; i--) {
    const s = state.shapes[i];
    if (s.type === 'text' && shapeContains(s, p)) return s;
  }
  for (let i = state.shapes.length - 1; i >= 0; i--) {
    const s = state.shapes[i];
    if (s.type !== 'text' && shapeContains(s, p)) return s;
  }
  return null;
}

function shapeContains(s, p) {
  if (s.type === 'text') {
    const b = textBounds(s);
    const pad = 4;
    return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
  }
  if (s.type === 'rect' || s.type === 'blur') {
    const { x, y, w, h } = norm(s);
    const pad = 2;
    return p.x >= x - pad && p.x <= x + w + pad && p.y >= y - pad && p.y <= y + h + pad;
  }
  if (s.type === 'ellipse') {
    const { x, y, w, h } = norm(s);
    const rx = Math.max(0.5, w / 2);
    const ry = Math.max(0.5, h / 2);
    const dx = (p.x - (x + w / 2)) / rx;
    const dy = (p.y - (y + h / 2)) / ry;
    return dx * dx + dy * dy <= 1.05;
  }
  if (s.type === 'line' || s.type === 'arrow') {
    return distanceToSegment(p, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }) <= Math.max(s.width, 4) + 2;
  }
  if (s.type === 'pen' || s.type === 'highlighter') {
    const stroke = s.type === 'highlighter' ? s.width * 4 : s.width;
    const tol = stroke / 2 + 4;
    for (let i = 1; i < s.points.length; i++) {
      if (distanceToSegment(p, s.points[i - 1], s.points[i]) <= tol) return true;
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
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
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

function openTextInput(e) {
  if (!textInput.hidden) commitText();
  const p = getPos(e);
  state.textPending = { x: p.x, y: p.y };
  textInput.value = '';
  textInput.style.color = state.color;
  textInput.style.fontFamily = TEXT_FONT_FAMILY;
  textInput.hidden = false;
  updateTextOverlay();
  requestAnimationFrame(() => textInput.focus());
}

function updateTextOverlay() {
  if (!state.textPending) return;
  const fsCss = state.fontSize * state.baseScale;
  textInput.style.fontSize = fsCss + 'px';
  textInput.style.lineHeight = '1.2';
  textInput.style.left = Math.round(state.textPending.x * state.baseScale) + 'px';
  textInput.style.top = Math.round(state.textPending.y * state.baseScale) + 'px';
  resizeTextOverlay();
}

function resizeTextOverlay() {
  const fsCss = state.fontSize * state.baseScale;
  measureCtx.font = `${fsCss}px ${TEXT_FONT_FAMILY}`;
  const text = textInput.value;
  const lines = text.length ? text.split('\n') : [''];
  let maxW = 0;
  for (const ln of lines) maxW = Math.max(maxW, measureCtx.measureText(ln).width);
  const lineH = fsCss * 1.2;
  const w = Math.max(14, Math.ceil(maxW) + Math.ceil(fsCss * 0.4) + 2);
  const h = Math.max(Math.ceil(lineH), Math.ceil(lines.length * lineH)) + 2;
  textInput.style.width = w + 'px';
  textInput.style.height = h + 'px';
}

function commitText() {
  const v = textInput.value.replace(/\s+$/, '');
  if (!v || !state.textPending) {
    closeTextInput();
    return;
  }
  addShape({
    type: 'text',
    text: v,
    x: state.textPending.x,
    y: state.textPending.y,
    color: state.color,
    size: state.fontSize
  });
  closeTextInput();
  render();
}

function closeTextInput() {
  textInput.hidden = true;
  textInput.value = '';
  state.textPending = null;
}

function bindUI() {
  document.querySelectorAll('[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  document.getElementById('color').addEventListener('input', e => state.color = e.target.value);
  document.querySelectorAll('#swatches button').forEach(btn => {
    btn.addEventListener('click', () => {
      state.color = btn.dataset.color;
      document.getElementById('color').value = btn.dataset.color;
    });
  });
  document.getElementById('width').addEventListener('input', e => {
    state.width = +e.target.value;
    document.getElementById('widthVal').textContent = e.target.value;
  });
  document.getElementById('fontSize').addEventListener('input', e => {
    state.fontSize = Math.max(8, +e.target.value || 22);
  });
  document.getElementById('blurAmt').addEventListener('input', e => {
    state.blurAmt = +e.target.value;
    document.getElementById('blurVal').textContent = e.target.value;
  });

  document.getElementById('undo').addEventListener('click', undo);
  document.getElementById('redo').addEventListener('click', redo);
  document.getElementById('clear').addEventListener('click', () => {
    if (state.shapes.length === 0) return;
    if (!confirm('Clear all annotations?')) return;
    state.redo = [];
    state.history = [];
    state.shapes = [];
    render();
  });

  document.getElementById('export').addEventListener('click', exportPng);
  document.getElementById('copy').addEventListener('click', copyToClipboard);
  document.getElementById('discard').addEventListener('click', discardCapture);

  document.getElementById('cropApply').addEventListener('click', applyCrop);
  document.getElementById('cropCancel').addEventListener('click', cancelCrop);

  textInput.addEventListener('input', resizeTextOverlay);
  textInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeTextInput(); }
  });

  window.addEventListener('keydown', e => {
    if (textInput.hidden === false) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((mod && e.key.toLowerCase() === 'y') || (mod && e.shiftKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); redo(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); exportPng(); }
    else if (e.key === 'Escape' && state.tool === 'crop') {
      if (state.cropRect) {
        state.cropRect = null;
        render();
      } else {
        cancelCrop();
      }
    }
  });

  window.addEventListener('resize', () => { fitCanvas(); render(); updateMeta(); });

  const area = document.getElementById('canvasArea');
  area.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setZoom(state.zoom * factor, e.clientX, e.clientY);
      return;
    }
    if (isAnnotationTool(state.tool)) {
      if (state.tool === 'text' && textInput.hidden) return;
      e.preventDefault();
      adjustToolSize(e.deltaY < 0 ? 1 : -1);
    }
  }, { passive: false });

  area.addEventListener('pointerdown', (e) => {
    if (state.tool !== 'crop') return;
    if (e.button !== 0) return;
    if (e.target.closest('.crop-bar')) return;
    e.preventDefault();
    cropDragging = true;
    area.setPointerCapture(e.pointerId);
    const p = clampToCanvas(getPos(e));
    state.cropRect = { x: p.x, y: p.y, w: 0, h: 0 };
    render();
  });

  area.addEventListener('pointermove', (e) => {
    if (!cropDragging || !state.cropRect) return;
    const p = clampToCanvas(getPos(e));
    state.cropRect.w = p.x - state.cropRect.x;
    state.cropRect.h = p.y - state.cropRect.y;
    render();
  });

  area.addEventListener('pointerup', () => {
    if (!cropDragging) return;
    cropDragging = false;
  });

  area.addEventListener('pointercancel', () => { cropDragging = false; });

  window.addEventListener('keydown', (e) => {
    if (textInput.hidden === false) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setZoom(state.zoom * 1.2); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setZoom(state.zoom / 1.2); }
    else if (e.key === '0') { e.preventDefault(); state.zoom = 1; applyScale(); updateMeta(); }
  });
}

function applyToolUI(tool) {
  state.tool = tool;
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  canvas.classList.remove('tool-select', 'tool-text', 'tool-crop');
  cropBar.hidden = (tool !== 'crop');
  if (tool === 'select') canvas.classList.add('tool-select');
  else if (tool === 'text') canvas.classList.add('tool-text');
  else if (tool === 'crop') canvas.classList.add('tool-crop');
}

function setTool(tool) {
  if (tool === state.tool) return;
  if (state.tool === 'crop' && tool !== 'crop') {
    state.cropRect = null;
  }
  applyToolUI(tool);
  render();
}

function undo() {
  const op = state.history.pop();
  if (!op) return;
  if (op.kind === 'add') {
    const i = state.shapes.indexOf(op.shape);
    if (i !== -1) state.shapes.splice(i, 1);
  } else if (op.kind === 'move') {
    translateShape(op.shape, -op.dx, -op.dy);
  } else if (op.kind === 'crop') {
    state.image = op.prevImage;
    state.shapes = op.prevShapes;
    state.cropRect = null;
    state.zoom = 1;
    layoutCanvas();
    updateMeta();
  }
  state.redo.push(op);
  render();
}

function redo() {
  const op = state.redo.pop();
  if (!op) return;
  if (op.kind === 'add') {
    if (!state.shapes.includes(op.shape)) state.shapes.push(op.shape);
  } else if (op.kind === 'move') {
    translateShape(op.shape, op.dx, op.dy);
  } else if (op.kind === 'crop') {
    state.image = op.newImage;
    state.shapes = [];
    state.cropRect = null;
    state.zoom = 1;
    layoutCanvas();
    updateMeta();
  }
  state.history.push(op);
  render();
}

function applyCrop() {
  if (!state.cropRect) { cancelCrop(); return; }
  const { x, y, w, h } = norm(state.cropRect);
  if (w < 4 || h < 4) { cancelCrop(); return; }

  const baked = document.createElement('canvas');
  baked.width = canvas.width;
  baked.height = canvas.height;
  const bctx = baked.getContext('2d');
  bctx.drawImage(state.image, 0, 0);
  drawAllShapes(bctx);

  const cropped = document.createElement('canvas');
  cropped.width = Math.round(w);
  cropped.height = Math.round(h);
  cropped.getContext('2d').drawImage(baked, x, y, w, h, 0, 0, w, h);

  const img = new Image();
  img.onload = () => {
    const prevImage = state.image;
    const prevShapes = state.shapes;
    state.history.push({
      kind: 'crop',
      prevImage,
      prevShapes,
      newImage: img
    });
    state.redo = [];
    state.image = img;
    state.shapes = [];
    state.cropRect = null;
    state.zoom = 1;
    applyToolUI('select');
    layoutCanvas();
    render();
    updateMeta();
  };
  img.onerror = () => flashMeta('Crop failed.');
  img.src = cropped.toDataURL('image/png');
}

function cancelCrop() {
  state.cropRect = null;
  if (state.tool === 'crop') applyToolUI('select');
  else cropBar.hidden = true;
  render();
}

function exportPng() {
  const out = bakeFinal();
  out.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `snapnotate-${ts}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    idbDelete(IDB_KEY).then(() => flashMeta('Saved. Capture cleared from local storage.')).catch(() => {});
  }, 'image/png');
}

async function copyToClipboard() {
  const out = bakeFinal();
  const blob = await new Promise(res => out.toBlob(res, 'image/png'));
  if (!blob) return;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    try { await idbDelete(IDB_KEY); } catch (_) {}
    flashMeta('Copied. Capture cleared from local storage.');
  } catch (e) {
    flashMeta('Copy failed: ' + (e.message || e));
  }
}

async function discardCapture() {
  if (!confirm('Discard this capture? It will be removed from local storage and the tab will close.')) return;
  try { await idbDelete(IDB_KEY); } catch (_) {}
  window.close();
}

function bakeFinal() {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const octx = out.getContext('2d');
  octx.drawImage(state.image, 0, 0);
  drawAllShapes(octx);
  return out;
}

function flashMeta(msg) {
  const prev = meta.textContent;
  meta.textContent = msg;
  setTimeout(() => { meta.textContent = prev; updateMeta(); }, 1800);
}
