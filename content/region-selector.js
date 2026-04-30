(() => {
  if (window.__snapnotateRegionActive) return;
  window.__snapnotateRegionActive = true;

  const overlay = document.createElement('div');
  overlay.className = 'snapnotate-overlay';

  const dim = document.createElement('div');
  dim.className = 'snapnotate-dim';
  overlay.appendChild(dim);

  const sel = document.createElement('div');
  sel.className = 'snapnotate-selection';
  overlay.appendChild(sel);

  const hint = document.createElement('div');
  hint.className = 'snapnotate-hint';
  hint.textContent = 'Drag to select. Esc to cancel.';
  overlay.appendChild(hint);

  const sizeLabel = document.createElement('div');
  sizeLabel.className = 'snapnotate-size';
  overlay.appendChild(sizeLabel);

  document.documentElement.appendChild(overlay);

  let startX = 0, startY = 0, dragging = false, rect = null;

  function setRect(x, y, w, h) {
    sel.style.left = x + 'px';
    sel.style.top = y + 'px';
    sel.style.width = w + 'px';
    sel.style.height = h + 'px';
    sel.style.display = 'block';
    sizeLabel.textContent = Math.round(w) + ' x ' + Math.round(h);
    sizeLabel.style.left = (x + w + 8) + 'px';
    sizeLabel.style.top = (y + h + 8) + 'px';
    sizeLabel.style.display = 'block';
  }

  function cleanup() {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
    window.__snapnotateRegionActive = false;
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
  }

  function onDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    setRect(startX, startY, 0, 0);
  }

  function onMove(e) {
    if (!dragging) return;
    e.preventDefault();
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    rect = { x, y, w, h };
    setRect(x, y, w, h);
  }

  function onUp(e) {
    if (!dragging) return;
    dragging = false;
    e.preventDefault();
    e.stopPropagation();
    if (!rect || rect.w < 4 || rect.h < 4) {
      cleanup();
      return;
    }
    const out = { ...rect };
    const dpr = window.devicePixelRatio || 1;
    cleanup();
    chrome.runtime.sendMessage({ type: 'REGION_SELECTED', rect: out, dpr });
  }

  document.addEventListener('keydown', onKey, true);
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
})();
