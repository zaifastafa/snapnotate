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

async function idbPut(key, value) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === 'capture-region') await startRegionCapture(tab);
  else if (command === 'capture-full-page') await captureFullPage(tab);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'CAPTURE_VISIBLE') {
        const tab = await getActiveTab(sender);
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
        await openEditor(dataUrl);
        sendResponse({ ok: true });
      } else if (msg.type === 'CAPTURE_REGION') {
        const tab = await getActiveTab(sender);
        await startRegionCapture(tab);
        sendResponse({ ok: true });
      } else if (msg.type === 'CAPTURE_FULL_PAGE') {
        const tab = await getActiveTab(sender);
        await captureFullPage(tab);
        sendResponse({ ok: true });
      } else if (msg.type === 'REGION_SELECTED') {
        await captureRegion(sender.tab, msg.rect, msg.viewport, msg.dpr);
        sendResponse({ ok: true });
      }
    } catch (e) {
      console.error('snapnotate background error', e);
      sendResponse({ ok: false, error: String(e && e.message || e) });
    }
  })();
  return true;
});

async function getActiveTab(sender) {
  if (sender && sender.tab) return sender.tab;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function startRegionCapture(tab) {
  if (!tab || !tab.id) return;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/region-selector.js']
  });
}

async function captureRegion(tab, rect, viewport, dpr) {
  await sleep(60);
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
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
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  const outBlob = await canvas.convertToBlob({ type: 'image/png' });
  return await blobToDataUrl(outBlob);
}

async function captureFullPage(tab) {
  if (!tab || !tab.id) return;
  try {
    await captureFullPageInner(tab);
  } catch (e) {
    console.error('snapnotate full-page capture failed', e);
    await openEditorWithError(`Full-page capture failed: ${e && e.message || e}`);
  }
}

async function captureFullPageInner(tab) {
  const [{ result: meta }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({
      scrollHeight: Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement.scrollHeight,
        document.body ? document.body.offsetHeight : 0,
        document.documentElement.offsetHeight
      ),
      scrollWidth: Math.max(
        document.body ? document.body.scrollWidth : 0,
        document.documentElement.scrollWidth
      ),
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      dpr: window.devicePixelRatio || 1,
      originalScrollY: window.scrollY,
      originalScrollX: window.scrollX
    })
  });

  const { scrollHeight, viewportHeight, dpr, originalScrollY, originalScrollX } = meta;

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      window.__snapnotateHidden = [];
      const els = document.querySelectorAll('*');
      for (const el of els) {
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' || cs.position === 'sticky') {
          window.__snapnotateHidden.push({ el, vis: el.style.visibility });
          el.style.visibility = 'hidden';
        }
      }
      window.__snapnotateOriginalOverflow = {
        body: document.body.style.overflow,
        html: document.documentElement.style.overflow
      };
    }
  });

  const positions = [];
  if (scrollHeight <= viewportHeight) {
    positions.push(0);
  } else {
    let p = 0;
    while (p + viewportHeight < scrollHeight) {
      positions.push(p);
      p += viewportHeight;
    }
    positions.push(scrollHeight - viewportHeight);
  }

  const captures = [];
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (y) => window.scrollTo(0, y),
      args: [pos]
    });
    await sleep(550);
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const blob = await (await fetch(url)).blob();
    const bm = await createImageBitmap(blob);
    captures.push({ pos, bm });
  }

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (sx, sy) => {
      window.scrollTo(sx, sy);
      if (window.__snapnotateHidden) {
        for (const { el, vis } of window.__snapnotateHidden) el.style.visibility = vis;
        delete window.__snapnotateHidden;
      }
    },
    args: [originalScrollX, originalScrollY]
  });

  const naturalW = captures[0].bm.width;
  const naturalH = Math.round(scrollHeight * dpr);
  const MAX_DIM = 16384;
  let scaleDown = 1;
  if (naturalH > MAX_DIM) scaleDown = MAX_DIM / naturalH;
  if (naturalW > MAX_DIM) scaleDown = Math.min(scaleDown, MAX_DIM / naturalW);
  const outW = Math.round(naturalW * scaleDown);
  const outH = Math.round(naturalH * scaleDown);
  const canvas = new OffscreenCanvas(outW, outH);
  const ctx = canvas.getContext('2d');
  for (const cap of captures) {
    const dy = Math.round(cap.pos * dpr * scaleDown);
    ctx.drawImage(cap.bm, 0, 0, cap.bm.width, cap.bm.height, 0, dy, Math.round(cap.bm.width * scaleDown), Math.round(cap.bm.height * scaleDown));
  }
  const outBlob = await canvas.convertToBlob({ type: 'image/png' });
  const outUrl = await blobToDataUrl(outBlob);
  await openEditor(outUrl);
}

async function openEditorWithError(errorMessage) {
  try {
    await idbPut(IDB_KEY, { error: errorMessage, ts: Date.now() });
  } catch (e) {
    console.error('snapnotate IDB error write failed', e);
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('editor/editor.html') });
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

async function openEditor(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    await idbPut(IDB_KEY, { blob, ts: Date.now() });
  } catch (e) {
    console.error('snapnotate IDB write failed', e);
    try {
      await idbPut(IDB_KEY, { error: `Could not save capture (${e && e.message || e}).`, ts: Date.now() });
    } catch (_) {}
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('editor/editor.html') });
}
