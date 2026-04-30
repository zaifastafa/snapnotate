async function send(type) {
  try {
    await chrome.runtime.sendMessage({ type });
  } catch (e) {
    console.error('snapnotate popup error', e);
  }
  window.close();
}

document.getElementById('region').addEventListener('click', () => send('CAPTURE_REGION'));
document.getElementById('visible').addEventListener('click', () => send('CAPTURE_VISIBLE'));
document.getElementById('full').addEventListener('click', () => send('CAPTURE_FULL_PAGE'));
