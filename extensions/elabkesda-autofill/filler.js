(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.LisBridgeFiller = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const PERSON_TITLE_RE = /\b(TN|NY|NN|AN|SDR|SDRI|BPK|IBU|HJ|H|IR|DR|DRS|DRA|KH|UST|BY)\b\.?/gi;

  const SECTION_PREFIX_RE =
    /^(HEMATOLOGI|KIMIA KLINIK|URIN LENGKAP|URINALISA|MIKROBIOLOGI(?: KLINIK)?|IMUNOSEROLOGI|SEROLOGI|FESES|NAPZA|PARASITOLOGI|BAKTERIOLOGI|PAKET MCU[^/]*)\s*\/\s*(.+)$/i;

  const CHEMISTRY_ALIASES = [
    { codes: ['UREUM', 'URE', 'UREA', 'BUN'], patterns: [/^ureum$/i, /^urea$/i, /^bun$/i] },
    { codes: ['KREA', 'CRE', 'CREA', 'CRE2'], patterns: [/^creatinin$/i, /^kreatinin$/i, /^creatinine$/i] },
    { codes: ['CHOL', 'CHO', 'TC'], patterns: [/^kolesterol(\s+total)?$/i, /^cholesterol(\s+total)?$/i] },
    { codes: ['TG', 'TRI', 'TRIG'], patterns: [/^trigliserid[a]?$/i, /^triglyceride[s]?$/i] },
    { codes: ['HDL', 'HDL-C'], patterns: [/^hdl(\s+kolesterol|\s+cholesterol)?$/i, /^kolesterol\s+hdl$/i] },
    { codes: ['LDL', 'LDL-C'], patterns: [/^ldl(\s+kolesterol|\s+cholesterol)?$/i, /^kolesterol\s+ldl$/i] },
    { codes: ['AU', 'UA'], patterns: [/^asam\s+urat$/i, /^uric\s+acid$/i] },
    { codes: ['SGOT', 'AST'], patterns: [/^sgot(\s*\/\s*ast)?$/i, /^ast(\s*\/\s*sgot)?$/i] },
    { codes: ['SGPT', 'ALT'], patterns: [/^sgpt(\s*\/\s*alt)?$/i, /^alt(\s*\/\s*sgpt)?$/i] },
    { codes: ['GDS', 'GLU'], patterns: [/^(gula|glukosa)\s+darah\s+sewaktu$/i, /^gds$/i] },
    { codes: ['GDP'], patterns: [/^(gula|glukosa)\s+darah\s+puasa$/i, /^gdp$/i] },
    { codes: ['G2PP'], patterns: [/^(gula|glukosa)\s+darah\s+2\s*j(am)?\s*pp$/i, /^gd2pp$/i, /^g2pp$/i] },
    { codes: ['HBA1C'], patterns: [/^hba1c$/i, /^hb\s*a1c$/i] },
    { codes: ['TP'], patterns: [/^protein\s+total$/i, /^total\s+protein$/i] },
    { codes: ['ALB'], patterns: [/^albumin$/i] },
    { codes: ['BILT', 'TBIL', 'T-BIL'], patterns: [/^bilirubin\s+total$/i] },
    { codes: ['BILD', 'DBIL', 'D-BIL'], patterns: [/^bilirubin\s+dire[ck]$/i, /^bilirubin\s+direct$/i] },
    { codes: ['ALP'], patterns: [/^alkali\s+fosfatase/i, /^alp$/i] },
    { codes: ['GGT'], patterns: [/^gamma\s*gt$/i, /^ggt$/i] },
    { codes: ['LDH'], patterns: [/^ldh$/i] },
    { codes: ['CK'], patterns: [/^ck$/i, /^cpk$/i] },
    { codes: ['CKMB', 'CK-MB'], patterns: [/^ck[\s-]?mb$/i] },
    { codes: ['AMY'], patterns: [/^amilase$/i, /^amylase$/i] },
    { codes: ['CA'], patterns: [/^kalsium$/i, /^calcium$/i] },
    { codes: ['CRP'], patterns: [/^crp$/i] },
    { codes: ['MALB'], patterns: [/^mikroalbumin/i, /^microalbumin/i, /^u-?albumin$/i] },
    { codes: ['TSH'], patterns: [/^tsh/i] },
    { codes: ['DDIM'], patterns: [/^d[\s-]?dimer$/i] },
    { codes: ['TROPT'], patterns: [/^troponin/i] },
    { codes: ['PCT'], patterns: [/^procalcitonin$/i, /^pct$/i] },
  ];

  function normalizeText(s) {
    return String(s ?? '')
      .replace(/[\u2000-\u200f\u00a0]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizePersonName(s) {
    return normalizeText(s)
      .toUpperCase()
      .replace(PERSON_TITLE_RE, ' ')
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const prev = new Array(b.length + 1);
    const curr = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
    }
    return prev[b.length];
  }

  function parsePatientContext(doc) {
    const labelEl = doc.querySelector('#data_pasien');
    const rawText = labelEl ? String(labelEl.textContent || '') : '';
    const pickField = (re) => {
      const m = re.exec(rawText);
      return m ? normalizeText(m[1]) : '';
    };

    const nama = pickField(/Nama\s*:\s*([^\r\n]+)/i);
    const erm = pickField(/No\.\s*eRM\s*:\s*([^\r\n]+)/i);
    const nik = pickField(/NIK\s*:\s*([^\r\n]+)/i);
    const jk = pickField(/JK\s*:\s*([^\r\n]+)/i);
    const lahir = pickField(/Lahir\s*:\s*([^\r\n]+)/i);

    const createdIdEl = doc.querySelector('#created_id');
    const antreanEl = doc.querySelector('input[name="Pendaftaran[antrean]"]');
    const labIdEl = doc.querySelector('#laboratorium_id');

    return {
      nama,
      erm,
      nik,
      jk,
      lahir,
      createdId: createdIdEl ? normalizeText(createdIdEl.textContent) : '',
      antrean: antreanEl ? normalizeText(antreanEl.value) : '',
      labId: labIdEl ? normalizeText(labIdEl.value) : '',
    };
  }

  function scoreSampleMatch(sample, patientCtx) {
    if (!sample || !patientCtx) return { score: 0, reason: '' };

    const pName = normalizePersonName(patientCtx.nama);
    const sName = normalizePersonName(sample.nama || sample.rawSampleId);
    const sNo = normalizeText(sample.noSampel).replace(/^0+/, '');
    const antrean = normalizeText(patientCtx.antrean).replace(/^0+/, '');
    const createdId = normalizeText(patientCtx.createdId);
    const labId = normalizeText(patientCtx.labId);
    const rawSid = normalizeText(sample.rawSampleId);

    if (rawSid && (rawSid === createdId || rawSid === labId)) {
      return { score: 95, reason: 'Cocok ID Order' };
    }

    if (pName && sName) {
      if (pName === sName) {
        return { score: 100, reason: 'Cocok Nama Persis' };
      }

      const pTokens = pName.split(' ').filter(Boolean);
      const sTokens = sName.split(' ').filter(Boolean);
      if (sTokens.length > 0 && sTokens.length <= pTokens.length) {
        const allMatch = sTokens.every((st, idx) => {
          const pt = pTokens[idx];
          if (!pt) return false;
          if (st === pt) return true;
          // Single-letter initial in any position (e.g. "DENI M RAMDANI" vs "DENI MUHAMAD RAMDANI", "DEDEH S" vs "DEDEH SETIAWATI")
          if (st.length === 1 && pt.startsWith(st)) return true;
          return false;
        });
        if (allMatch) {
          return { score: 85, reason: 'Cocok Nama / Inisial' };
        }
      }

      if (pName.includes(sName) && sName.length >= 4) {
        return { score: 78, reason: 'Cocok Bagian Nama' };
      }

      const maxLen = Math.max(pName.length, sName.length);
      if (maxLen >= 5) {
        const dist = levenshtein(pName, sName);
        if (dist <= 1 || (maxLen >= 8 && dist <= 2)) {
          return { score: 70, reason: 'Mirip Nama (Cek Ulang)' };
        }
      }
    }

    if (sNo && antrean && sNo === antrean) {
      return { score: 75, reason: 'Cocok No. Antrean' };
    }

    return { score: 0, reason: '' };
  }

  function cleanLabelText(raw) {
    return normalizeText(raw).replace(/^↳\s*/, '').trim();
  }

  function classifySection(sectionText, subSectionText) {
    const sec = `${sectionText || ''} ${subSectionText || ''}`.toUpperCase();
    if (/\b(URIN|URINALISA|SEDIMEN|FESES|MIKROBIOLOGI|NAPZA)\b/.test(sec)) {
      if (/\b(URIN|URINALISA|SEDIMEN)\b/.test(sec)) return 'urine';
      return 'other';
    }
    if (/\b(HEMATOLOGI|DARAH LENGKAP|DARAH RUTIN|HITUNG JENIS)\b/.test(sec)) {
      return 'hematology';
    }
    if (/\b(KIMIA KLINIK|KIMIA DARAH|GLUKOSA|GULA DARAH|LEMAK|FUNGSI HATI|FUNGSI GINJAL|HBA1C)\b/.test(sec)) {
      return 'chemistry';
    }
    return 'other';
  }

  function scanLabRows(doc) {
    const tbody = doc.querySelector('#tabel_detail');
    if (!tbody) return [];

    const trs = Array.from(tbody.querySelectorAll('tr'));
    let currentSection = '';
    let currentSubSection = '';
    const rows = [];

    for (const tr of trs) {
      const tds = Array.from(tr.children).filter((el) => el.tagName === 'TD');
      if (tds.length === 0) continue;

      const hasilEl = tr.querySelector('[name^="LabDetail["][name$="][hasil]"]');
      const td0 = tds[0];
      const td0ReadonlyInput = td0.querySelector('input[readonly]');
      const td0Strong = td0.querySelector('strong');
      const rawTd0Text = td0ReadonlyInput
        ? String(td0ReadonlyInput.value || '')
        : td0Strong
        ? String(td0Strong.textContent || '')
        : String(td0.textContent || '');
      const normalizedTd0 = normalizeText(rawTd0Text);

      if (!hasilEl) {
        if (!normalizedTd0) continue;
        if (normalizedTd0.startsWith('↳')) {
          currentSubSection = cleanLabelText(normalizedTd0);
        } else if (!/^PAKET\b/i.test(normalizedTd0)) {
          currentSection = normalizedTd0;
          currentSubSection = '';
        }
        continue;
      }

      let rowSection = currentSection;
      let rowSubSection = currentSubSection;
      let cleanLabel = cleanLabelText(normalizedTd0);
      const secMatch = SECTION_PREFIX_RE.exec(cleanLabel);
      if (secMatch) {
        rowSection = secMatch[1].trim();
        rowSubSection = '';
        currentSection = rowSection;
        currentSubSection = '';
        cleanLabel = secMatch[2].trim();
      }

      const satuanEl = tr.querySelector('input[name^="LabDetail["][name$="][satuan]"]');
      const satuan = satuanEl ? normalizeText(satuanEl.value) : '';
      const category = classifySection(rowSection, rowSubSection);

      rows.push({
        tr,
        rowId: tr.id || '',
        section: rowSection,
        subSection: rowSubSection,
        category,
        label: cleanLabel,
        satuan,
        inputEl: hasilEl,
        inputName: hasilEl.getAttribute('name') || '',
        inputType: hasilEl.tagName === 'SELECT' ? 'select' : (hasilEl.getAttribute('type') || 'text').toLowerCase(),
      });
    }

    return rows;
  }

  function matchHematologyRow(rowInfo, hem, formFlags, opts) {
    if (!hem || rowInfo.category !== 'hematology') return null;
    if (rowInfo.inputType === 'select') return null;
    // Double guard against urine sediment rows (/LPB, /LPK)
    if (/\/lp[bk]/i.test(rowInfo.satuan)) return null;

    const lbl = rowInfo.label.toLowerCase();
    const wbcPltMode = opts.wbcPltMode === 'perUl' ? 'perUl' : '10e3';

    if (/^(hemoglobin|hb)$/.test(lbl)) {
      return hem.hgb !== null ? { key: 'hgb', value: hem.hgb } : null;
    }
    if (/^(leukosit|hitung jumlah leukosit|wbc)$/.test(lbl)) {
      const val = wbcPltMode === 'perUl' ? hem.wbcPerUl : hem.wbc10e3;
      return val !== null ? { key: 'wbc', value: val } : null;
    }
    if (/^(eritrosit|hitung jumlah eritrosit|rbc)$/.test(lbl)) {
      return hem.rbc !== null ? { key: 'rbc', value: hem.rbc } : null;
    }
    if (/^(hematokrit|hct|ht)$/.test(lbl)) {
      return hem.hct !== null ? { key: 'hct', value: hem.hct } : null;
    }
    if (/^(trombosit|hitung jumlah trombosit|plt)$/.test(lbl)) {
      const val = wbcPltMode === 'perUl' ? hem.pltPerUl : hem.plt10e3;
      return val !== null ? { key: 'plt', value: val } : null;
    }
    if (/^basofil$/.test(lbl)) {
      return hem.basofil !== null ? { key: 'basofil', value: hem.basofil } : null;
    }
    if (/^eosinofil$/.test(lbl)) {
      return hem.eosinofil !== null ? { key: 'eosinofil', value: hem.eosinofil } : null;
    }
    if (/^(neutrofil\s+batang|stab)$/.test(lbl)) {
      return hem.neutrofilBatang !== null ? { key: 'neutrofilBatang', value: hem.neutrofilBatang } : null;
    }
    if (/^(neutrofil\s+segmen|segmen)$/.test(lbl)) {
      return hem.neutrofilSegmen !== null ? { key: 'neutrofilSegmen', value: hem.neutrofilSegmen } : null;
    }
    if (/^neutrofil$/.test(lbl)) {
      if (formFlags.hasSplitNeutrofil) return null;
      return hem.neutrofil !== null ? { key: 'neutrofil', value: hem.neutrofil } : null;
    }
    if (/^limfosit$/.test(lbl)) {
      return hem.limfosit !== null ? { key: 'limfosit', value: hem.limfosit } : null;
    }
    if (/^monosit$/.test(lbl)) {
      return hem.monosit !== null ? { key: 'monosit', value: hem.monosit } : null;
    }

    if (opts.includeIndices !== false) {
      if (/^mcv$/.test(lbl)) return hem.mcv !== null ? { key: 'mcv', value: hem.mcv } : null;
      if (/^mch$/.test(lbl)) return hem.mch !== null ? { key: 'mch', value: hem.mch } : null;
      if (/^mchc$/.test(lbl)) return hem.mchc !== null ? { key: 'mchc', value: hem.mchc } : null;
    }

    return null;
  }

  function matchOtherRow(rowInfo, otherItems) {
    if (!Array.isArray(otherItems) || otherItems.length === 0) return null;
    if (rowInfo.category === 'hematology' || rowInfo.category === 'urine') return null;
    if (rowInfo.inputType === 'select') return null;

    const lbl = rowInfo.label;
    for (const alias of CHEMISTRY_ALIASES) {
      if (!alias.patterns.some((re) => re.test(lbl))) continue;
      const found = otherItems.find((it) => {
        const c1 = String(it.lisCode || '').toUpperCase();
        const c2 = String(it.rawCode || '').toUpperCase();
        return alias.codes.includes(c1) || alias.codes.includes(c2);
      });
      if (found && found.value !== undefined && found.value !== null && String(found.value).trim() !== '') {
        return { key: found.lisCode, value: String(found.value).trim() };
      }
    }
    return null;
  }

  function dispatchFormEvents(el) {
    if (typeof Event === 'function' && typeof el.dispatchEvent === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function applySampleToForm(doc, sample, options) {
    const opts = Object.assign(
      {
        wbcPltMode: '10e3',
        includeIndices: true,
        includeOther: true,
        overwriteExisting: false,
      },
      options || {}
    );

    const rows = scanLabRows(doc);
    const hemRows = rows.filter((r) => r.category === 'hematology');
    const hasBatang = hemRows.some((r) => /^(neutrofil\s+batang|stab)$/i.test(r.label));
    const hasSegmen = hemRows.some((r) => /^(neutrofil\s+segmen|segmen)$/i.test(r.label));
    const formFlags = { hasSplitNeutrofil: hasBatang && hasSegmen };
    const outOfRangeSet = new Set(Array.isArray(sample.outOfRangeKeys) ? sample.outOfRangeKeys : []);

    const filled = [];
    const skippedExisting = [];
    const undoRecords = [];

    for (const rowInfo of rows) {
      if (rowInfo.inputEl.disabled || rowInfo.inputEl.readOnly) continue;

      let match = null;
      if (sample.hematology) {
        match = matchHematologyRow(rowInfo, sample.hematology, formFlags, opts);
      }
      if (!match && opts.includeOther) {
        match = matchOtherRow(rowInfo, sample.otherItems);
      }
      if (!match) continue;

      const currentVal = String(rowInfo.inputEl.value ?? '').trim();
      if (currentVal !== '' && !opts.overwriteExisting) {
        skippedExisting.push({ label: rowInfo.label, existing: currentVal, proposed: match.value });
        continue;
      }

      const isOutOfRange = outOfRangeSet.has(match.key);
      undoRecords.push({
        el: rowInfo.inputEl,
        prevValue: rowInfo.inputEl.value,
        prevBg: rowInfo.inputEl.style ? rowInfo.inputEl.style.backgroundColor : '',
        prevBorder: rowInfo.inputEl.style ? rowInfo.inputEl.style.borderColor : '',
        prevOutline: rowInfo.inputEl.style ? rowInfo.inputEl.style.outline : '',
        prevTitle: rowInfo.inputEl.title || '',
      });

      rowInfo.inputEl.value = String(match.value);
      if (rowInfo.inputEl.style) {
        if (isOutOfRange) {
          rowInfo.inputEl.style.backgroundColor = '#ffe4e6';
          rowInfo.inputEl.style.borderColor = '#e11d48';
          rowInfo.inputEl.style.outline = '2px solid rgba(225, 29, 72, 0.35)';
        } else {
          rowInfo.inputEl.style.backgroundColor = '#dcfce7';
          rowInfo.inputEl.style.borderColor = '#16a34a';
          rowInfo.inputEl.style.outline = '2px solid rgba(22, 163, 74, 0.3)';
        }
      }
      rowInfo.inputEl.title = `Diisi dari LIS Bridge (${sample.nama || sample.rawSampleId})${
        isOutOfRange ? ' — DI LUAR RENTANG NORMAL, cek Status!' : ''
      }`;
      dispatchFormEvents(rowInfo.inputEl);

      filled.push({
        label: rowInfo.label,
        key: match.key,
        value: String(match.value),
        outOfRange: isOutOfRange,
        inputName: rowInfo.inputName,
      });
    }

    if (undoRecords.length > 0) {
      doc.__lisBridgeLastUndo = undoRecords;
    }

    return {
      totalFormRows: rows.length,
      hematologyRowsFound: hemRows.length,
      filled,
      skippedExisting,
      notes: Array.isArray(sample.notes) ? sample.notes : [],
      canUndo: Array.isArray(doc.__lisBridgeLastUndo) && doc.__lisBridgeLastUndo.length > 0,
    };
  }

  function undoLastFill(doc) {
    const records = doc.__lisBridgeLastUndo;
    if (!Array.isArray(records) || records.length === 0) {
      return { restored: 0 };
    }
    for (const rec of records) {
      rec.el.value = rec.prevValue;
      if (rec.el.style) {
        rec.el.style.backgroundColor = rec.prevBg;
        rec.el.style.borderColor = rec.prevBorder;
        rec.el.style.outline = rec.prevOutline;
      }
      rec.el.title = rec.prevTitle;
      dispatchFormEvents(rec.el);
    }
    const count = records.length;
    doc.__lisBridgeLastUndo = [];
    return { restored: count };
  }

  return {
    parsePatientContext,
    scoreSampleMatch,
    scanLabRows,
    applySampleToForm,
    undoLastFill,
    normalizePersonName,
  };
});
