(() => {
  if (window.__snapnotateRegionActive) return;
  window.__snapnotateRegionActive = true;

  // A shadow root keeps the page's own CSS from restyling (or breaking) the overlay.
  const host = document.createElement('snapnotate-region');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  // Built with DOM calls instead of innerHTML so pages enforcing Trusted Types cannot block it.
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const style = el('style', null, `
      :host { all: initial; }
      .overlay {
        position: fixed; inset: 0; cursor: crosshair; user-select: none; -webkit-user-select: none;
        touch-action: none; font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      }
      .dim { position: absolute; inset: 0; background: rgba(8, 10, 12, 0.42); }
      .selection {
        position: absolute; display: none; pointer-events: none;
        outline: 1.5px solid #ffffff; outline-offset: 0;
        box-shadow: 0 0 0 100000px rgba(8, 10, 12, 0.42), 0 0 0 3px rgba(94, 234, 212, 0.55);
      }
      .overlay.has-selection .dim { display: none; }
      .hint {
        position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
        display: flex; align-items: center; gap: 10px;
        padding: 8px 14px; border-radius: 999px; background: #1e2024; color: #e9ebee;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35); pointer-events: none; white-space: nowrap;
        transition: opacity 120ms ease;
      }
      .overlay.has-selection .hint { opacity: 0; }
      kbd {
        padding: 1px 6px; border-radius: 5px; border: 1px solid #3a3f46; border-bottom-width: 2px;
        background: #26292e; color: #e9ebee; font: 500 11px/1.5 inherit;
      }
      .size {
        position: absolute; display: none; padding: 3px 7px; border-radius: 6px;
        background: #1e2024; color: #e9ebee; font: 500 12px/1.3 inherit;
        font-variant-numeric: tabular-nums; pointer-events: none; white-space: nowrap;
      }
  `);
  const overlay = el('div', 'overlay');
  const sel = el('div', 'selection');
  const hint = el('div', 'hint', 'Drag to select an area');
  hint.append(el('kbd', null, 'Esc'), document.createTextNode('to cancel'));
  const sizeLabel = el('div', 'size');
  overlay.append(el('div', 'dim'), sel, hint, sizeLabel);
  root.append(style, overlay);
  document.documentElement.appendChild(host);

  let start = null;
  let rect = null;

  function setRect(x, y, w, h) {
    overlay.classList.add('has-selection');
    Object.assign(sel.style, { display: 'block', left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    sizeLabel.textContent = `${Math.round(w)} \u00d7 ${Math.round(h)}`;
    sizeLabel.style.display = 'block';
    // Keep the label inside the viewport: below the box when there is room, otherwise inside it.
    const labelW = sizeLabel.offsetWidth;
    const labelH = sizeLabel.offsetHeight;
    let lx = x + w - labelW;
    let ly = y + h + 8;
    if (ly + labelH > innerHeight - 4) ly = y + h - labelH - 8;
    if (lx < 4) lx = 4;
    sizeLabel.style.left = lx + 'px';
    sizeLabel.style.top = ly + 'px';
  }

  function cleanup() {
    host.remove();
    document.removeEventListener('keydown', onKey, true);
    window.__snapnotateRegionActive = false;
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
    rect = null;
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!start) return;
    const x = Math.max(0, Math.min(start.x, e.clientX));
    const y = Math.max(0, Math.min(start.y, e.clientY));
    const w = Math.min(innerWidth, Math.max(start.x, e.clientX)) - x;
    const h = Math.min(innerHeight, Math.max(start.y, e.clientY)) - y;
    rect = { x, y, w, h };
    setRect(x, y, w, h);
  });

  overlay.addEventListener('pointerup', () => {
    if (!start) return;
    start = null;
    if (!rect || rect.w < 4 || rect.h < 4) {
      // A click without a drag resets, so a slip of the mouse does not cancel the whole capture.
      overlay.classList.remove('has-selection');
      sel.style.display = 'none';
      sizeLabel.style.display = 'none';
      return;
    }
    const out = { ...rect };
    const viewport = { w: innerWidth, h: innerHeight };
    cleanup();
    // Wait for the overlay to leave the screen before the screenshot is taken.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      chrome.runtime.sendMessage({ type: 'REGION_SELECTED', rect: out, viewport, dpr: window.devicePixelRatio || 1 });
    }));
  });

  document.addEventListener('keydown', onKey, true);
})();
