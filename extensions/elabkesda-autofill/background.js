const DEFAULT_BRIDGE_URLS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

async function fetchWithTimeout(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'FETCH_AUTOFILL_RESULTS') {
    return false;
  }

  (async () => {
    const params = new URLSearchParams();
    params.set('limit', String(message.limit || 40));
    if (message.query) params.set('q', String(message.query));
    if (message.includeQc) params.set('includeQc', '1');
    const qs = params.toString();

    const customBase = message.bridgeUrl ? [String(message.bridgeUrl).replace(/\/+$/, '')] : [];
    const candidates = [...new Set([...customBase, ...DEFAULT_BRIDGE_URLS])];

    let lastErr = 'Tidak dapat terhubung ke LIS Bridge (localhost:3000)';
    for (const base of candidates) {
      try {
        const data = await fetchWithTimeout(`${base}/api/autofill/results?${qs}`, 5000);
        sendResponse({ ok: true, bridgeUrl: base, data });
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    sendResponse({
      ok: false,
      error: `LIS Bridge tidak merespons di localhost:3000 (${lastErr}). Pastikan aplikasi LIS Bridge Patklin sedang berjalan.`,
    });
  })();

  return true;
});
