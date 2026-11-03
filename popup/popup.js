const actions = [...document.querySelectorAll('.action')];
const notice = document.getElementById('notice');
const noticeText = document.getElementById('noticeText');

function isRestrictedUrl(url) {
  if (!url) return false;
  return /^(chrome|chrome-extension|chrome-untrusted|edge|about|devtools|view-source|chrome-search):/i.test(url)
    || /^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i.test(url);
}

function showNotice(text, isError) {
  noticeText.textContent = text;
  notice.classList.toggle('is-error', !!isError);
  notice.hidden = false;
}

function setDisabled(disabled, except) {
  for (const btn of actions) if (btn !== except) btn.disabled = disabled;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || isRestrictedUrl(tab.url)) {
    showNotice('Chrome does not allow extensions to capture this page. Open a regular website to take a screenshot.');
    setDisabled(true);
  } else {
    actions[0].focus();
  }

  // Show the shortcuts the user actually has, since they can be rebound in Chrome.
  const commands = await chrome.commands.getAll();
  for (const btn of actions) {
    const cmd = commands.find(c => c.name === btn.dataset.command);
    const slot = btn.querySelector('[data-keys]');
    if (!slot || !cmd || !cmd.shortcut) continue;
    const parts = cmd.shortcut.includes('+') ? cmd.shortcut.split('+') : [...cmd.shortcut];
    for (const part of parts) {
      const kbd = document.createElement('kbd');
      kbd.textContent = part;
      slot.appendChild(kbd);
    }
    btn.setAttribute('aria-keyshortcuts', cmd.shortcut);
  }
}

async function run(btn) {
  if (btn.disabled || btn.classList.contains('is-busy')) return;
  notice.hidden = true;
  const isFull = btn.dataset.type === 'CAPTURE_FULL_PAGE';
  if (isFull) {
    btn.classList.add('is-busy');
    btn.querySelector('.action-desc').textContent = 'Starting…';
    setDisabled(true, btn);
  }
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: btn.dataset.type });
  } catch (e) {
    res = { ok: false, error: (e && e.message) || String(e) };
  }
  if (res && res.ok) {
    window.close();
    return;
  }
  btn.classList.remove('is-busy');
  const desc = btn.querySelector('.action-desc');
  if (desc.dataset.default) desc.textContent = desc.dataset.default;
  setDisabled(false);
  showNotice((res && res.error) || 'The capture did not finish. Try again.', true);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'CAPTURE_PROGRESS') return;
  const btn = document.getElementById('full');
  if (!btn.classList.contains('is-busy')) return;
  const pct = msg.total ? Math.round((msg.done / msg.total) * 100) : 0;
  btn.querySelector('.progress-bar').style.width = pct + '%';
  btn.querySelector('.action-desc').textContent = msg.done < msg.total
    ? `Capturing part ${msg.done + 1} of ${msg.total}…`
    : 'Stitching the image…';
});

for (const btn of actions) btn.addEventListener('click', () => run(btn));

document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const enabled = actions.filter(b => !b.disabled);
  if (!enabled.length) return;
  const i = enabled.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? (i + 1) % enabled.length : (i - 1 + enabled.length) % enabled.length;
  enabled[next].focus();
});

document.getElementById('shortcuts').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  window.close();
});

init();
