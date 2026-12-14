(function () {
  'use strict';

  const Filler = window.LisBridgeFiller;
  const STORAGE_KEY = 'lisBridgeAutofillPrefs';
  const DEFAULT_PREFS = {
    wbcPltMode: '10e3',
    includeIndices: true,
    includeOther: true,
    overwriteExisting: false,
  };

  let prefs = Object.assign({}, DEFAULT_PREFS);
  let activeTabId = null;
  let formReady = false;
  let patientCtx = null;
  let samples = [];

  const tabBar = document.getElementById('tabBar');
  const searchInput = document.getElementById('searchInput');
  const wbcPltSelect = document.getElementById('wbcPltSelect');
  const chkIndices = document.getElementById('chkIndices');
  const chkOverwrite = document.getElementById('chkOverwrite');
  const statusBox = document.getElementById('statusBox');
  const sampleList = document.getElementById('sampleList');
  const undoBtn = document.getElementById('undoBtn');
  const refreshBtn = document.getElementById('refreshBtn');

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function setStatus(kind, html) {
    statusBox.className = `status show ${kind}`;
    statusBox.innerHTML = html;
  }

  function loadPrefs() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        if (res && res[STORAGE_KEY]) {
          prefs = Object.assign({}, DEFAULT_PREFS, res[STORAGE_KEY]);
        }
        wbcPltSelect.value = prefs.wbcPltMode;
        chkIndices.checked = prefs.includeIndices;
        chkOverwrite.checked = prefs.overwriteExisting;
        resolve();
      });
    });
  }

  function savePrefs() {
    chrome.storage.local.set({ [STORAGE_KEY]: prefs });
  }

  function sendTabMessage(tabId, payload) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false });
      });
    });
  }

  function fetchBridgeSamples() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'FETCH_AUTOFILL_RESULTS', limit: 40 }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: 'Tidak ada respons.' });
      });
    });
  }

  function formatPreview(sample) {
    const parts = [];
    if (sample.hematology) {
      const h = sample.hematology;
      const wbc = prefs.wbcPltMode === 'perUl' ? h.wbcPerUl : h.wbc10e3;
      const plt = prefs.wbcPltMode === 'perUl' ? h.pltPerUl : h.plt10e3;
      if (h.hgb !== null) parts.push(`Hb ${h.hgb}`);
      if (wbc !== null) parts.push(`Leu ${wbc}`);
      if (h.rbc !== null) parts.push(`Eri ${h.rbc}`);
      if (h.hct !== null) parts.push(`Ht ${h.hct}`);
      if (plt !== null) parts.push(`Trom ${plt}`);
      if (sample.hasDiffCount) {
        parts.push(`Diff ${h.basofil}/${h.eosinofil}/${h.neutrofil}/${h.limfosit}/${h.monosit}`);
      }
      if (prefs.includeIndices && (h.mcv || h.mch || h.mchc)) {
        parts.push(`MCV ${h.mcv || '-'} / MCH ${h.mch || '-'} / MCHC ${h.mchc || '-'}`);
      }
    }
    if (Array.isArray(sample.otherItems)) {
      for (const it of sample.otherItems.slice(0, 4)) {
        parts.push(`${it.name}: ${it.value}`);
      }
    }
    return parts.join(' • ') || '(tidak ada parameter numerik)';
  }

  function render() {
    const q = (searchInput.value || '').trim().toLowerCase();
    const ranked = samples
      .map((s) => ({ sample: s, match: patientCtx ? Filler.scoreSampleMatch(s, patientCtx) : { score: 0, reason: '' } }))
      .filter(({ sample }) => {
        if (!q) return true;
        const hay = `${sample.nama} ${sample.noSampel} ${sample.rawSampleId} ${sample.instrumentId}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        if (b.match.score !== a.match.score) return b.match.score - a.match.score;
        return String(b.sample.receivedAt).localeCompare(String(a.sample.receivedAt));
      });

    if (ranked.length === 0) {
      sampleList.innerHTML = '<div class="empty">Belum ada hasil alat yang cocok.</div>';
      return;
    }

    sampleList.innerHTML = ranked
      .map(({ sample, match }) => {
        const title = sample.nama
          ? `${sample.nama}${sample.noSampel ? ` (${sample.noSampel})` : ''}`
          : sample.rawSampleId;
        const badge = match.score >= 70 ? `<span class="badge">${esc(match.reason)}</span>` : '';
        const warn =
          sample.notes && sample.notes.length
            ? `<div class="item-warn">⚠ ${esc(sample.notes.join(' • '))}</div>`
            : '';
        return `
          <div class="item ${match.score >= 70 ? 'matched' : ''}">
            <div class="item-top">
              <div>
                <div class="item-name">${esc(title)}${badge}</div>
                <div class="item-meta">${esc(sample.dateStr)} ${esc(sample.timeStr)} &middot; ${esc(sample.instrumentId)}</div>
              </div>
              <button class="fill-btn" data-id="${sample.resultId}" ${formReady ? '' : 'disabled'}>Isi Form</button>
            </div>
            <div class="item-vals">${esc(formatPreview(sample))}</div>
            ${warn}
          </div>
        `;
      })
      .join('');

    sampleList.querySelectorAll('.fill-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!formReady || !activeTabId) return;
        const rid = Number(btn.getAttribute('data-id'));
        const sample = samples.find((s) => s.resultId === rid);
        if (!sample) return;
        const resp = await sendTabMessage(activeTabId, {
          type: 'APPLY_AUTOFILL_SAMPLE',
          sample,
          options: prefs,
        });
        if (!resp.ok) {
          setStatus('err', esc(resp.error || 'Gagal mengisi form. Coba reload halaman eLabkesda.'));
          return;
        }
        const r = resp.result;
        undoBtn.style.display = r.canUndo ? 'inline-block' : 'none';
        if (r.filled.length === 0 && r.skippedExisting.length > 0) {
          setStatus(
            'warn',
            `Tidak ada kolom kosong (${r.skippedExisting.length} sudah terisi). Centang <strong>Timpa yg terisi</strong> jika ingin mengganti.`
          );
        } else {
          setStatus(
            'ok',
            `<strong>${r.filled.length} kolom terisi.</strong> Belum disimpan — periksa lalu klik <strong>Update</strong> di eLabkesda.`
          );
        }
      });
    });
  }

  async function init() {
    await loadPrefs();
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    activeTabId = tab ? tab.id : null;

    if (tab && tab.url && tab.url.startsWith('https://elabkesda-purwakarta.epuskesmas.id/laboratorium/edit')) {
      const ctxResp = await sendTabMessage(tab.id, { type: 'GET_FORM_CONTEXT' });
      if (ctxResp.ok) {
        formReady = true;
        patientCtx = ctxResp.patient;
        undoBtn.style.display = ctxResp.canUndo ? 'inline-block' : 'none';
        tabBar.className = 'bar';
        tabBar.innerHTML = patientCtx?.nama
          ? `Pasien: <strong>${esc(patientCtx.nama)}</strong> &middot; ${ctxResp.hematologyRows} baris Hematologi`
          : `Form Ubah Data Laboratorium siap (${ctxResp.hematologyRows} baris Hematologi)`;
      } else {
        formReady = false;
        tabBar.className = 'bar warn';
        tabBar.textContent = 'Refresh (F5) tab eLabkesda sekali agar ekstensi aktif di halaman ini.';
      }
    } else {
      formReady = false;
      tabBar.className = 'bar warn';
      tabBar.textContent = 'Buka halaman "Ubah Data Laboratorium" (/laboratorium/edit/...) di eLabkesda terlebih dahulu.';
    }

    const resp = await fetchBridgeSamples();
    if (!resp.ok) {
      samples = [];
      setStatus('err', esc(resp.error));
      sampleList.innerHTML = '<div class="empty">Gagal terhubung ke localhost:3000.</div>';
      return;
    }
    samples = resp.data?.results || [];
    render();
  }

  refreshBtn.addEventListener('click', () => void init());
  searchInput.addEventListener('input', () => render());
  wbcPltSelect.addEventListener('change', () => {
    prefs.wbcPltMode = wbcPltSelect.value === 'perUl' ? 'perUl' : '10e3';
    savePrefs();
    render();
  });
  chkIndices.addEventListener('change', () => {
    prefs.includeIndices = chkIndices.checked;
    savePrefs();
    render();
  });
  chkOverwrite.addEventListener('change', () => {
    prefs.overwriteExisting = chkOverwrite.checked;
    savePrefs();
  });
  undoBtn.addEventListener('click', async () => {
    if (!activeTabId) return;
    const resp = await sendTabMessage(activeTabId, { type: 'UNDO_AUTOFILL' });
    undoBtn.style.display = 'none';
    if (resp.ok) {
      setStatus('ok', `Mengembalikan <strong>${resp.result.restored} kolom</strong> ke nilai sebelumnya.`);
    }
  });

  void init();
})();
