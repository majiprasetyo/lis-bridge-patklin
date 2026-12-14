(function () {
  'use strict';

  if (window.__lisBridgeWidgetLoaded) return;
  window.__lisBridgeWidgetLoaded = true;

  const Filler = window.LisBridgeFiller;
  if (!Filler) return;

  const STORAGE_KEY = 'lisBridgeAutofillPrefs';
  const DEFAULT_PREFS = {
    wbcPltMode: '10e3',
    includeIndices: true,
    includeOther: true,
    overwriteExisting: false,
  };

  let prefs = Object.assign({}, DEFAULT_PREFS);
  let samples = [];
  let isOpen = false;
  let lastStatusMsg = '';
  let lastStatusKind = 'info';

  function loadPrefs() {
    return new Promise((resolve) => {
      if (!chrome?.storage?.local) return resolve(prefs);
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        if (res && res[STORAGE_KEY]) {
          prefs = Object.assign({}, DEFAULT_PREFS, res[STORAGE_KEY]);
        }
        resolve(prefs);
      });
    });
  }

  function savePrefs() {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.set({ [STORAGE_KEY]: prefs });
  }

  function fetchBridgeSamples(query) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: 'FETCH_AUTOFILL_RESULTS', query: query || '', limit: 40 },
        (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, error: 'Tidak ada respons dari ekstensi.' });
        }
      );
    });
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
    if (Array.isArray(sample.otherItems) && sample.otherItems.length > 0) {
      for (const it of sample.otherItems.slice(0, 4)) {
        parts.push(`${it.name}: ${it.value}`);
      }
    }
    return parts.join(' • ') || '(tidak ada parameter numerik)';
  }

  // Create Shadow DOM host so eLabkesda Bootstrap CSS never conflicts
  const host = document.createElement('div');
  host.id = 'lis-bridge-autofill-host';
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483000;';
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fab {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: #0f766e;
        color: #ffffff;
        border: none;
        border-radius: 999px;
        padding: 10px 16px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.28);
        transition: transform 0.12s ease, background 0.12s ease;
      }
      .fab:hover { background: #115e59; transform: translateY(-1px); }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #4ade80; display: inline-block; }
      .drawer {
        width: 390px;
        max-width: calc(100vw - 28px);
        max-height: 78vh;
        display: none;
        flex-direction: column;
        background: #ffffff;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 12px;
        box-shadow: 0 14px 40px rgba(15, 23, 42, 0.32);
        overflow: hidden;
        margin-bottom: 10px;
      }
      .drawer.open { display: flex; }
      .hdr {
        background: #0f172a;
        color: #f8fafc;
        padding: 11px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .hdr-title { font-size: 13.5px; font-weight: 700; }
      .hdr-sub { font-size: 11px; color: #94a3b8; margin-top: 2px; }
      .icon-btn {
        background: #1e293b;
        color: #e2e8f0;
        border: 1px solid #334155;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .icon-btn:hover { background: #334155; }
      .patient-bar {
        background: #f0fdf4;
        border-bottom: 1px solid #bbf7d0;
        padding: 7px 12px;
        font-size: 11.5px;
        color: #166534;
      }
      .controls {
        padding: 9px 12px;
        border-bottom: 1px solid #e2e8f0;
        background: #f8fafc;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .search-row { display: flex; gap: 6px; }
      .search-row input {
        flex: 1;
        padding: 6px 9px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        font-size: 12px;
      }
      .opts-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 12px;
        align-items: center;
        font-size: 11px;
        color: #334155;
      }
      .opts-row label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
      .opts-row select {
        font-size: 11px;
        padding: 2px 5px;
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        background: #fff;
      }
      .status-banner {
        display: none;
        padding: 8px 12px;
        font-size: 11.5px;
        border-bottom: 1px solid #e2e8f0;
        line-height: 1.4;
      }
      .status-banner.show { display: block; }
      .status-banner.ok { background: #ecfdf5; color: #065f46; border-bottom-color: #a7f3d0; }
      .status-banner.warn { background: #fffbeb; color: #92400e; border-bottom-color: #fde68a; }
      .status-banner.err { background: #fef2f2; color: #991b1b; border-bottom-color: #fecaca; }
      .list {
        overflow-y: auto;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-height: 120px;
      }
      .item {
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 9px 10px;
        background: #ffffff;
      }
      .item.matched {
        border-color: #16a34a;
        background: #f0fdf4;
      }
      .item-top {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 8px;
      }
      .item-name { font-size: 12.5px; font-weight: 700; color: #0f172a; }
      .item-meta { font-size: 10.5px; color: #64748b; margin-top: 2px; }
      .item-vals { font-size: 11px; color: #334155; margin-top: 6px; line-height: 1.4; }
      .item-warn { font-size: 10.5px; color: #b45309; margin-top: 4px; }
      .badge {
        display: inline-block;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 999px;
        margin-left: 4px;
        vertical-align: middle;
      }
      .b-match { background: #dcfce7; color: #166534; }
      .b-qc { background: #fef3c7; color: #92400e; }
      .fill-btn {
        background: #0f766e;
        color: #ffffff;
        border: none;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      .fill-btn:hover { background: #115e59; }
      .ftr {
        padding: 7px 12px;
        border-top: 1px solid #e2e8f0;
        background: #f8fafc;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 10.5px;
        color: #64748b;
      }
      .undo-btn {
        background: #f1f5f9;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 4px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .undo-btn:hover { background: #e2e8f0; }
      .empty { text-align: center; color: #64748b; font-size: 12px; padding: 20px 10px; }
    </style>

    <div class="drawer" id="drawer">
      <div class="hdr">
        <div>
          <div class="hdr-title">LIS Bridge — Autofill eLabkesda</div>
          <div class="hdr-sub">Sumber: localhost:3000 &middot; Tidak auto-simpan</div>
        </div>
        <div style="display:flex;gap:5px;">
          <button class="icon-btn" id="refreshBtn" title="Muat ulang data dari alat">Refresh</button>
          <button class="icon-btn" id="closeBtn" title="Tutup">✕</button>
        </div>
      </div>
      <div class="patient-bar" id="patientBar">Memeriksa pasien pada form...</div>
      <div class="controls">
        <div class="search-row">
          <input id="searchInput" type="text" placeholder="Cari nama pasien atau Sample ID..." />
        </div>
        <div class="opts-row">
          <label>
            WBC/PLT:
            <select id="wbcPltSelect">
              <option value="10e3">7.900 (10^3/µL)</option>
              <option value="perUl">7900 (/µL)</option>
            </select>
          </label>
          <label><input type="checkbox" id="chkIndices" /> MCV/MCH/MCHC</label>
          <label><input type="checkbox" id="chkOverwrite" /> Timpa yg terisi</label>
        </div>
      </div>
      <div class="status-banner" id="statusBanner"></div>
      <div class="list" id="sampleList"><div class="empty">Klik Refresh untuk memuat hasil alat...</div></div>
      <div class="ftr">
        <span>Cek hasil &amp; Status, lalu klik <strong>Update</strong> sendiri.</span>
        <button class="undo-btn" id="undoBtn" style="display:none;">Undo</button>
      </div>
    </div>

    <div style="text-align:right;">
      <button class="fab" id="fabBtn" title="Buka LIS Bridge Autofill 1-Klik">
        <span class="dot"></span>
        <span>LIS Bridge • Autofill</span>
      </button>
    </div>
  `;

  const drawerEl = shadow.getElementById('drawer');
  const fabBtn = shadow.getElementById('fabBtn');
  const closeBtn = shadow.getElementById('closeBtn');
  const refreshBtn = shadow.getElementById('refreshBtn');
  const patientBar = shadow.getElementById('patientBar');
  const searchInput = shadow.getElementById('searchInput');
  const wbcPltSelect = shadow.getElementById('wbcPltSelect');
  const chkIndices = shadow.getElementById('chkIndices');
  const chkOverwrite = shadow.getElementById('chkOverwrite');
  const statusBanner = shadow.getElementById('statusBanner');
  const sampleList = shadow.getElementById('sampleList');
  const undoBtn = shadow.getElementById('undoBtn');

  function setStatus(kind, msg) {
    lastStatusKind = kind;
    lastStatusMsg = msg;
    statusBanner.className = `status-banner show ${kind}`;
    statusBanner.innerHTML = msg;
  }

  function updatePatientBar() {
    const ctx = Filler.parsePatientContext(document);
    const rows = Filler.scanLabRows(document);
    const hemCount = rows.filter((r) => r.category === 'hematology').length;
    if (ctx.nama) {
      patientBar.innerHTML = `Pasien Form: <strong>${esc(ctx.nama)}</strong>${
        ctx.erm ? ` &middot; eRM ${esc(ctx.erm)}` : ''
      } &middot; ${hemCount} baris Hematologi`;
    } else {
      patientBar.textContent = `Form siap (${rows.length} baris pemeriksaan, ${hemCount} Hematologi)`;
    }
    return ctx;
  }

  function renderSamples() {
    const ctx = updatePatientBar();
    const filter = (searchInput.value || '').trim().toLowerCase();

    const ranked = samples
      .map((s) => {
        const m = Filler.scoreSampleMatch(s, ctx);
        return { sample: s, match: m };
      })
      .filter(({ sample }) => {
        if (!filter) return true;
        const hay = `${sample.nama} ${sample.noSampel} ${sample.rawSampleId} ${sample.instrumentId}`.toLowerCase();
        return hay.includes(filter);
      })
      .sort((a, b) => {
        if (b.match.score !== a.match.score) return b.match.score - a.match.score;
        return String(b.sample.receivedAt).localeCompare(String(a.sample.receivedAt));
      });

    if (ranked.length === 0) {
      sampleList.innerHTML = '<div class="empty">Tidak ada hasil alat yang cocok.</div>';
      return;
    }

    sampleList.innerHTML = ranked
      .map(({ sample, match }) => {
        const title = sample.nama
          ? `${sample.nama}${sample.noSampel ? ` (${sample.noSampel})` : ''}`
          : sample.rawSampleId;
        const badgeMatch =
          match.score >= 70 ? `<span class="badge b-match">${esc(match.reason)}</span>` : '';
        const badgeQc = sample.suspiciousQc
          ? '<span class="badge b-qc">Dicurigai QC</span>'
          : '';
        const warnHtml =
          sample.notes && sample.notes.length
            ? `<div class="item-warn">⚠ ${esc(sample.notes.join(' • '))}</div>`
            : '';

        return `
          <div class="item ${match.score >= 70 ? 'matched' : ''}">
            <div class="item-top">
              <div>
                <div class="item-name">${esc(title)}${badgeMatch}${badgeQc}</div>
                <div class="item-meta">${esc(sample.dateStr)} ${esc(sample.timeStr)} &middot; ${esc(sample.instrumentId)}</div>
              </div>
              <button class="fill-btn" data-result-id="${sample.resultId}">Isi Form</button>
            </div>
            <div class="item-vals">${esc(formatPreview(sample))}</div>
            ${warnHtml}
          </div>
        `;
      })
      .join('');

    sampleList.querySelectorAll('.fill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = Number(btn.getAttribute('data-result-id'));
        const target = samples.find((s) => s.resultId === rid);
        if (!target) return;
        runFill(target);
      });
    });
  }

  function runFill(sample) {
    const res = Filler.applySampleToForm(document, sample, prefs);
    undoBtn.style.display = res.canUndo ? 'inline-block' : 'none';

    if (res.filled.length === 0 && res.skippedExisting.length > 0) {
      setStatus(
        'warn',
        `Tidak ada kolom kosong yang diisi (${res.skippedExisting.length} kolom sudah terisi). Centang <strong>"Timpa yg terisi"</strong> jika ingin mengganti nilai lama.`
      );
      return res;
    }

    if (res.filled.length === 0) {
      setStatus(
        'warn',
        `Tidak ada kolom cocok di form ini (${res.hematologyRowsFound} baris Hematologi ditemukan).`
      );
      return res;
    }

    const outOfRangeCount = res.filled.filter((f) => f.outOfRange).length;
    let msg = `<strong>${res.filled.length} kolom terisi</strong> dari <strong>${esc(
      sample.nama || sample.rawSampleId
    )}</strong>.`;
    if (res.skippedExisting.length > 0) {
      msg += ` (${res.skippedExisting.length} kolom sudah terisi dilewati.)`;
    }
    if (outOfRangeCount > 0) {
      msg += ` <br/>⚠ <strong>${outOfRangeCount} nilai di luar normal</strong> ditandai merah muda — cek switch Status!`;
    }
    if (res.notes.length > 0) {
      msg += `<br/>Catatan: ${esc(res.notes.join('; '))}`;
    }
    msg += '<br/>Belum disimpan — silakan review lalu klik <strong>Update</strong>.';
    setStatus(outOfRangeCount > 0 || res.notes.length > 0 ? 'warn' : 'ok', msg);
    return res;
  }

  async function refreshData() {
    sampleList.innerHTML = '<div class="empty">Mengambil data dari LIS Bridge (localhost:3000)...</div>';
    const resp = await fetchBridgeSamples('');
    if (!resp.ok) {
      samples = [];
      setStatus('err', esc(resp.error));
      sampleList.innerHTML = '<div class="empty">Gagal terhubung ke localhost:3000.</div>';
      return;
    }
    samples = resp.data?.results || [];
    if (!lastStatusMsg || lastStatusKind === 'err') {
      statusBanner.className = 'status-banner';
    }
    renderSamples();
  }

  fabBtn.addEventListener('click', async () => {
    isOpen = !isOpen;
    drawerEl.classList.toggle('open', isOpen);
    if (isOpen) {
      await loadPrefs();
      wbcPltSelect.value = prefs.wbcPltMode;
      chkIndices.checked = prefs.includeIndices;
      chkOverwrite.checked = prefs.overwriteExisting;
      await refreshData();
    }
  });

  closeBtn.addEventListener('click', () => {
    isOpen = false;
    drawerEl.classList.remove('open');
  });

  refreshBtn.addEventListener('click', () => {
    void refreshData();
  });

  searchInput.addEventListener('input', () => renderSamples());

  wbcPltSelect.addEventListener('change', () => {
    prefs.wbcPltMode = wbcPltSelect.value === 'perUl' ? 'perUl' : '10e3';
    savePrefs();
    renderSamples();
  });

  chkIndices.addEventListener('change', () => {
    prefs.includeIndices = chkIndices.checked;
    savePrefs();
    renderSamples();
  });

  chkOverwrite.addEventListener('change', () => {
    prefs.overwriteExisting = chkOverwrite.checked;
    savePrefs();
  });

  undoBtn.addEventListener('click', () => {
    const res = Filler.undoLastFill(document);
    undoBtn.style.display = 'none';
    setStatus('ok', `Berhasil mengembalikan <strong>${res.restored} kolom</strong> ke nilai sebelumnya.`);
  });

  // Allow toolbar popup.js to query or trigger autofill on the active tab
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'GET_FORM_CONTEXT') {
      const patient = Filler.parsePatientContext(document);
      const rows = Filler.scanLabRows(document);
      sendResponse({
        ok: true,
        patient,
        totalRows: rows.length,
        hematologyRows: rows.filter((r) => r.category === 'hematology').length,
        canUndo: Array.isArray(document.__lisBridgeLastUndo) && document.__lisBridgeLastUndo.length > 0,
      });
      return false;
    }
    if (msg.type === 'APPLY_AUTOFILL_SAMPLE') {
      prefs = Object.assign({}, prefs, msg.options || {});
      savePrefs();
      const result = runFill(msg.sample);
      sendResponse({ ok: true, result });
      return false;
    }
    if (msg.type === 'UNDO_AUTOFILL') {
      const result = Filler.undoLastFill(document);
      undoBtn.style.display = 'none';
      sendResponse({ ok: true, result });
      return false;
    }
    return false;
  });

  void loadPrefs();
})();
