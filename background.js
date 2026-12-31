const IDB_NAME = 'snapnotate';
const IDB_VERSION = 1;
const IDB_STORE = 'captures';
const IDB_KEY = 'current';
// Chrome allows about two captureVisibleTab calls per second.
const CAPTURE_INTERVAL_MS = 550;
const MAX_CANVAS_DIM = 16384;
// The page decides its own height, so a full-page capture stops after this many screens (about a minute).
const MAX_FRAMES = 100;
const EDITOR_URL = chrome.runtime.getURL('editor/editor.html');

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

async function idbPut(key, value) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

// Deletes the stored capture only if it belongs to the given editor tab. The read and the
// delete share one transaction, so a newer capture owned by another tab is never removed.
function idbDeleteIfOwnedBy(tabId) {
  return idbWithCapture((capture, store) => { if (capture.tabId === tabId) store.delete(IDB_KEY); });
}

// Moves ownership of the stored capture to a new tab id, in one transaction.
function idbTransferOwner(fromTabId, toTabId) {
  return idbWithCapture((capture, store) => {
    if (capture.tabId === fromTabId) store.put({ ...capture, tabId: toTabId }, IDB_KEY);
  });
}

// Runs fn(capture, store) inside one transaction if a capture is stored. Resolves with the capture.
async function idbWithCapture(fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => { if (req.result) fn(req.result, store); };
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

/* ---------- Capture cleanup ---------- */

// A capture lives only as long as its editor tab. Reloading the tab keeps it; closing it deletes it.
chrome.tabs.onRemoved.addListener((tabId) => {
  idbDeleteIfOwnedBy(tabId).catch(e => console.error('snapnotate cleanup failed', e));
});

// Chrome gives a tab a new id when it replaces it (for example when it discards a background
// tab to save memory). Ownership follows the tab, so closing it later still deletes the capture.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  idbTransferOwner(removedTabId, addedTabId).catch(e => console.error('snapnotate owner transfer failed', e));
});

// An editor tab open when the browser quit never fires onRemoved, so leftovers go at startup.
chrome.runtime.onStartup.addListener(async () => {
  const db = await openDb().catch(() => null);
  if (!db) return;
  const tx = db.transaction(IDB_STORE, 'readwrite');
  tx.objectStore(IDB_STORE).delete(IDB_KEY);
  tx.oncomplete = tx.onerror = () => db.close();
});

// Disabling or reloading the extension closes its editor tabs without an onRemoved event, so each
// start of this worker removes a capture whose tab is gone. The owner may have left the editor
// page and can still come back to it. Any open editor tab also keeps the capture, because a tab
// that Chrome just replaced has a new id. A capture younger than a minute may still be opening.
async function sweepOrphanedCapture() {
  const capture = await idbWithCapture(() => {});
  if (!capture || Date.now() - capture.ts < 60000) return;
  if ((await chrome.tabs.query({ url: EDITOR_URL })).length) return;
  if (capture.tabId != null && await chrome.tabs.get(capture.tabId).catch(() => null)) return;
  await idbWithCapture((now, store) => { if (now.ts === capture.ts) store.delete(IDB_KEY); });
}
sweepOrphanedCapture().catch(e => console.error('snapnotate sweep failed', e));

/* ---------- Restricted pages ---------- */

const RESTRICTED_MESSAGE = 'Chrome does not allow extensions to capture this page. Open a regular website and try again.';

function isRestrictedUrl(url) {
  if (!url) return false;
  return /^(chrome|chrome-extension|chrome-untrusted|edge|about|devtools|view-source|chrome-search):/i.test(url)
    || /^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i.test(url);
}

function friendlyError(e) {
  const text = (e && e.message) || String(e);
  if (/cannot be scripted|cannot access|chrome:\/\/|extensions gallery|permission|activeTab/i.test(text)) return RESTRICTED_MESSAGE;
  return text;
}

/* ---------- Toolbar badge ---------- */

async function setBadge(tabId, text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: color || '#0d9488' });
    await chrome.action.setBadgeText({ tabId, text });
  } catch (_) {}
}

async function flashError(tab, message) {
  if (!tab || tab.id == null) return;
  await setBadge(tab.id, '!', '#d93636');
  try { await chrome.action.setTitle({ tabId: tab.id, title: `Snapnotate: ${message}` }); } catch (_) {}
  setTimeout(async () => {
    await setBadge(tab.id, '');
    try { await chrome.action.setTitle({ tabId: tab.id, title: 'Snapnotate' }); } catch (_) {}
  }, 4000);
}

function notifyPopup(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

/* ---------- Entry points ---------- */

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  try {
    if (command === 'capture-region') await startRegionCapture(tab);
    else if (command === 'capture-full-page') await captureFullPage(tab);
  } catch (e) {
    console.error('snapnotate shortcut capture failed', e);
    await flashError(tab, friendlyError(e));
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'CAPTURE_PROGRESS') return false;
  (async () => {
    try {
      if (msg.type === 'CAPTURE_VISIBLE') {
        const tab = await getActiveTab(sender);
        await captureVisible(tab);
      } else if (msg.type === 'CAPTURE_REGION') {
        await startRegionCapture(await getActiveTab(sender));
      } else if (msg.type === 'CAPTURE_FULL_PAGE') {
        await captureFullPage(await getActiveTab(sender));
      } else if (msg.type === 'REGION_SELECTED') {
        await captureRegion(sender.tab, msg.rect, msg.viewport, msg.dpr);
      }
      sendResponse({ ok: true });
    } catch (e) {
      console.error('snapnotate background error', e);
      // The region selector is gone by now, so the toolbar icon reports the failure on the tab in front.
      if (msg.type === 'REGION_SELECTED') {
        const [front] = await chrome.tabs.query({ active: true, windowId: sender.tab.windowId }).catch(() => []);
        await flashError(front, friendlyError(e));
      }
      sendResponse({ ok: false, error: friendlyError(e) });
    }
  })();
  return true;
});

async function getActiveTab(sender) {
  if (sender && sender.tab) return sender.tab;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function assertCapturable(tab) {
  if (!tab || tab.id == null) throw new Error('No active tab to capture.');
  if (isRestrictedUrl(tab.url)) throw new Error(RESTRICTED_MESSAGE);
}

/* ---------- Visible and region ---------- */

// captureVisibleTab photographs whichever tab is active in the window. Checking before and after
// keeps another tab's content out of the image when the user switches tabs during a capture.
async function screenshotTab(tab) {
  await assertStillActive(tab);
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  await assertStillActive(tab);
  return dataUrl;
}

async function assertStillActive(tab) {
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  if (!now || !now.active || now.windowId !== tab.windowId) {
    throw new Error('The capture stopped because another tab came to the front. Keep the tab open until it finishes.');
  }
}

async function captureVisible(tab) {
  assertCapturable(tab);
  await openEditor(await screenshotTab(tab));
}

async function startRegionCapture(tab) {
  assertCapturable(tab);
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/region-selector.js']
  });
}

async function captureRegion(tab, rect, viewport, dpr) {
  await sleep(60);
  const dataUrl = await screenshotTab(tab);
  const cropped = await cropDataUrl(dataUrl, rect, viewport, dpr);
  await openEditor(cropped);
}

async function cropDataUrl(dataUrl, rect, viewport, dpr) {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  // Derive the scale from the screenshot itself so browser zoom levels crop correctly.
  const scale = viewport && viewport.w ? bitmap.width / viewport.w : dpr;
  const sx = Math.max(0, Math.round(rect.x * scale));
  const sy = Math.max(0, Math.round(rect.y * scale));
  const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.w * scale)));
  const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.h * scale)));
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  return await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

/* ---------- Full page ---------- */

const PAGE_CHANGED_MESSAGE = 'The page reloaded or changed during the capture. Try again.';

let fullPageBusy = false;

async function captureFullPage(tab) {
  assertCapturable(tab);
  if (fullPageBusy) throw new Error('A full-page capture is already running.');
  fullPageBusy = true;
  try {
    await captureFullPageInner(tab);
  } catch (e) {
    console.error('snapnotate full-page capture failed', e);
    const message = friendlyError(e);
    if (message === RESTRICTED_MESSAGE) throw e;
    await openEditorWithError(`Full-page capture failed: ${message}`);
  } finally {
    fullPageBusy = false;
    await setBadge(tab.id, '');
  }
}

function runInTab(tab, func, args = []) {
  return chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
}

async function captureFullPageInner(tab) {
  const [{ result: meta }] = await runInTab(tab, () => {
    const doc = document.documentElement;
    const body = document.body;
    const state = {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      htmlScrollBehavior: doc.style.scrollBehavior,
      hidden: []
    };
    window.__snapnotateFullPage = state;
    // Smooth scrolling would make each frame land mid-animation.
    doc.style.scrollBehavior = 'auto';
    const scrolling = document.scrollingElement || doc;
    const pageHeight = scrolling.scrollHeight;
    // overflow: hidden on html or body stops the window from scrolling, whatever the content height.
    const hidden = (n) => n && getComputedStyle(n).overflowY === 'hidden';
    const windowScrolls = pageHeight > window.innerHeight + 1 && !hidden(doc) && !hidden(body);

    // App-style pages keep the window still and scroll an inner panel (or the body itself).
    // Then the largest scrollable element that covers a good part of the viewport is used.
    let scroller = null;
    if (!windowScrolls) {
      let bestArea = 0;
      for (const el of [body, ...document.querySelectorAll('body *')]) {
        if (!el || el.scrollHeight <= el.clientHeight + 1) continue;
        if (el.clientHeight < window.innerHeight * 0.3 || el.clientWidth < window.innerWidth * 0.4) continue;
        const overflow = getComputedStyle(el).overflowY;
        if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;
        const area = el.clientWidth * el.clientHeight;
        if (area > bestArea) { bestArea = area; scroller = el; }
      }
    }

    // Scrollbars would otherwise be baked into every stitched frame.
    const style = document.createElement('style');
    style.textContent = 'html, [data-snapnotate-scroller] { scrollbar-width: none !important; } '
      + 'html::-webkit-scrollbar, [data-snapnotate-scroller]::-webkit-scrollbar { display: none !important; }';
    doc.appendChild(style);
    state.style = style;

    const base = { viewportHeight: window.innerHeight, viewportWidth: window.innerWidth };
    if (!scroller) return { ...base, mode: 'window', scrollHeight: pageHeight };

    state.scroller = scroller;
    state.scrollerTop = scroller.scrollTop;
    state.scrollerBehavior = scroller.style.scrollBehavior;
    scroller.style.scrollBehavior = 'auto';
    scroller.setAttribute('data-snapnotate-scroller', '');
    const r = scroller.getBoundingClientRect();
    const bg = [body, doc].map(n => n && getComputedStyle(n).backgroundColor)
      .find(c => c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c));
    return {
      ...base,
      mode: 'element',
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      rect: {
        left: r.left + scroller.clientLeft,
        top: r.top + scroller.clientTop,
        width: scroller.clientWidth,
        height: scroller.clientHeight
      },
      background: bg || '#ffffff'
    };
  });

  const { viewportHeight } = meta;
  const view = meta.mode === 'element' ? meta.clientHeight : viewportHeight;
  // Frames overlap by 1 CSS px. The reported viewport height is rounded and can exceed what
  // the screenshot shows by a fraction of a pixel, which would otherwise leave gaps.
  const step = Math.max(1, view - 1);
  const scrollHeight = Math.min(meta.scrollHeight, view + step * (MAX_FRAMES - 1));
  const notice = scrollHeight < meta.scrollHeight
    ? `This page is very long. Only the first ${MAX_FRAMES} screens were captured.` : undefined;
  const positions = [];
  for (let p = 0; p + view < scrollHeight; p += step) positions.push(p);
  positions.push(Math.max(0, scrollHeight - view));
  // Element mode: the output is the first screen, stretched by the panel's hidden content.
  const extra = meta.mode === 'element' ? scrollHeight - meta.clientHeight : 0;
  const outputHeight = meta.mode === 'element' ? viewportHeight + extra : scrollHeight;

  let stitch = null;
  try {
    for (let i = 0; i < positions.length; i++) {
      await setBadge(tab.id, `${Math.round((i / positions.length) * 100)}%`);
      notifyPopup({ type: 'CAPTURE_PROGRESS', done: i, total: positions.length });
      const [{ result: actualY }] = await runInTab(tab, (y, hideFixed) => {
        const state = window.__snapnotateFullPage;
        if (!state) return null;
        // Fixed and sticky elements stay in the first frame and are hidden afterwards so they appear once.
        if (hideFixed && !state.hiddenApplied) {
          state.hiddenApplied = true;
          for (const el of document.querySelectorAll('body *')) {
            // The scrolling panel and its containers must stay visible, even when fixed.
            if (state.scroller && el.contains(state.scroller)) continue;
            const pos = getComputedStyle(el).position;
            if (pos === 'fixed' || pos === 'sticky') {
              state.hidden.push({ el, value: el.style.getPropertyValue('visibility'), priority: el.style.getPropertyPriority('visibility') });
              el.style.setProperty('visibility', 'hidden', 'important');
            }
          }
        }
        if (state.scroller) {
          state.scroller.scrollTop = y;
          return state.scroller.scrollTop;
        }
        window.scrollTo({ left: 0, top: y, behavior: 'instant' });
        return window.scrollY;
      }, [positions[i], i > 0]);
      if (actualY == null) throw new Error(PAGE_CHANGED_MESSAGE);
      await sleep(CAPTURE_INTERVAL_MS);
      const url = await screenshotTab(tab);
      const bm = await createImageBitmap(await (await fetch(url)).blob());
      // Each frame is drawn into the output and released at once, so memory stays at one frame.
      if (!stitch) stitch = createStitchCanvas(bm.width, meta.viewportWidth, outputHeight, meta.background);
      const vw = meta.viewportWidth;
      if (meta.mode === 'window') {
        stitch.draw(bm, 0, 0, vw, viewportHeight, 0, actualY);
      } else if (i === 0) {
        // The first screen gives everything around the panel; what sits below the panel
        // moves down by the panel's hidden height.
        const bottom = meta.rect.top + meta.rect.height;
        stitch.draw(bm, 0, 0, vw, bottom, 0, actualY);
        stitch.draw(bm, 0, bottom, vw, viewportHeight - bottom, 0, bottom + extra);
      } else {
        const r = meta.rect;
        stitch.draw(bm, r.left, r.top, r.width, r.height, r.left, r.top + actualY);
      }
      bm.close();
    }
    // Each frame confirms that the previous one still showed the same document. This covers the last one.
    const [{ result: samePage }] = await runInTab(tab, () => !!window.__snapnotateFullPage);
    if (!samePage) throw new Error(PAGE_CHANGED_MESSAGE);
  } finally {
    await runInTab(tab, () => {
      const state = window.__snapnotateFullPage;
      if (!state) return;
      for (const { el, value, priority } of state.hidden) {
        if (value) el.style.setProperty('visibility', value, priority);
        else el.style.removeProperty('visibility');
      }
      if (state.style) state.style.remove();
      if (state.scroller) {
        state.scroller.scrollTop = state.scrollerTop;
        state.scroller.style.scrollBehavior = state.scrollerBehavior;
        state.scroller.removeAttribute('data-snapnotate-scroller');
      }
      window.scrollTo({ left: state.scrollX, top: state.scrollY, behavior: 'instant' });
      document.documentElement.style.scrollBehavior = state.htmlScrollBehavior;
      delete window.__snapnotateFullPage;
    }).catch(() => {});
  }

  notifyPopup({ type: 'CAPTURE_PROGRESS', done: positions.length, total: positions.length });

  await openEditor(await blobToDataUrl(await stitch.finish().convertToBlob({ type: 'image/png' })), notice);
}

// Output canvas for a full-page capture. draw() copies a rectangle of a frame, in CSS pixels,
// to a position in the output, also in CSS pixels.
function createStitchCanvas(frameW, viewportWidth, heightCss, background) {
  const pxPerCss = frameW / viewportWidth;
  const naturalH = Math.round(heightCss * pxPerCss);
  const scaleDown = Math.min(1, MAX_CANVAS_DIM / naturalH, MAX_CANVAS_DIM / frameW);
  const canvas = new OffscreenCanvas(Math.round(frameW * scaleDown), Math.round(naturalH * scaleDown));
  const ctx = canvas.getContext('2d');
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const src = (v) => Math.round(v * pxPerCss);
  const dst = (v) => Math.round(v * pxPerCss * scaleDown);
  let paintedBottom = 0;
  // The source is clamped to the pixels the screenshot really has: at non-integer scales the
  // reported viewport size can be a fraction of a pixel larger than the image. Destination
  // edges are rounded (not origin and size separately) so adjacent slices meet exactly.
  const draw = (bm, sx, sy, sw, sh, dx, dy) => {
    const sx0 = src(sx), sy0 = src(sy);
    const sx1 = Math.min(src(sx + sw), bm.width), sy1 = Math.min(src(sy + sh), bm.height);
    if (sx1 <= sx0 || sy1 <= sy0) return;
    const dx0 = dst(dx), dy0 = dst(dy);
    const dx1 = dst(dx + (sx1 - sx0) / pxPerCss), dy1 = dst(dy + (sy1 - sy0) / pxPerCss);
    ctx.drawImage(bm, sx0, sy0, sx1 - sx0, sy1 - sy0, dx0, dy0, dx1 - dx0, dy1 - dy0);
    paintedBottom = Math.max(paintedBottom, dy1);
  };
  // Drops rows at the bottom that no frame reached, so the image never ends in a blank strip.
  const finish = () => {
    if (paintedBottom <= 0 || paintedBottom >= canvas.height) return canvas;
    const trimmed = new OffscreenCanvas(canvas.width, paintedBottom);
    trimmed.getContext('2d').drawImage(canvas, 0, 0);
    return trimmed;
  };
  return { draw, finish };
}

/* ---------- Editor hand-off ---------- */

async function openEditorWithError(errorMessage) {
  try {
    await idbPut(IDB_KEY, { error: errorMessage, ts: Date.now() });
  } catch (e) {
    console.error('snapnotate IDB error write failed', e);
  }
  await openEditorTab();
}

async function openEditor(dataUrl, notice) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    await idbPut(IDB_KEY, { blob, ts: Date.now(), notice });
  } catch (e) {
    console.error('snapnotate IDB write failed', e);
    try {
      await idbPut(IDB_KEY, { error: `Could not save the capture (${(e && e.message) || e}).`, ts: Date.now() });
    } catch (_) {}
  }
  await openEditorTab();
}

// Gives the stored capture to the new editor tab right away, so closing the tab before the
// editor has loaded still deletes it. An unowned capture has tabId undefined.
async function openEditorTab() {
  let tab;
  try {
    tab = await chrome.tabs.create({ url: EDITOR_URL });
  } catch (e) {
    await idbDeleteIfOwnedBy(undefined).catch(() => {});
    throw e;
  }
  // The editor is open at this point, so a storage error here must not count as a failed capture.
  try {
    await idbTransferOwner(undefined, tab.id);
    const open = await chrome.tabs.get(tab.id).catch(() => null);
    if (!open) await idbDeleteIfOwnedBy(tab.id);
  } catch (e) {
    console.error('snapnotate owner update failed', e);
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
