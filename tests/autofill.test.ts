import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeStore } from '../src/db/store.ts';
import { buildAutofillEntry, buildAutofillList, formatPerUlTo10e3 } from '../src/lis/autofill.ts';
import type { NormalizedLabMessage } from '../src/types.ts';

import '../extensions/elabkesda-autofill/filler.js';

const Filler = (globalThis as any).LisBridgeFiller;

function makeSysmexMsg(overrides?: Partial<NormalizedLabMessage>): NormalizedLabMessage {
  return {
    instrumentId: 'sysmex-xn330-1',
    driver: 'sysmex-xn330',
    protocol: 'ASTM-E1394',
    sampleId: 'DAPITSON 012',
    isQc: false,
    receivedAt: '2026-12-14T02:30:00.000Z',
    items: [
      { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '10.6', unit: 'g/dL' },
      { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '7900', unit: '/mm3' },
      { rawCode: 'RBC', lisCode: 'ERI', name: 'Eritrosit', value: '4.29', unit: 'juta/mm3' },
      { rawCode: 'HCT', lisCode: 'HT', name: 'Hematokrit', value: '34.1', unit: '%' },
      { rawCode: 'PLT', lisCode: 'TROM', name: 'Trombosit', value: '211000', unit: '/mm3' },
      { rawCode: 'MCV', lisCode: 'MCV', name: 'MCV', value: '79.5', unit: 'fL' },
      { rawCode: 'MCH', lisCode: 'MCH', name: 'MCH', value: '24.6', unit: 'pg' },
      { rawCode: 'MCHC', lisCode: 'MCHC', name: 'MCHC', value: '31.0', unit: 'g/dL' },
      { rawCode: 'BASO%', lisCode: 'DIFF-BAS', name: 'Basofil', value: '0.3', unit: '%' },
      { rawCode: 'EO%', lisCode: 'DIFF-EOS', name: 'Eosinofil', value: '1.2', unit: '%' },
      { rawCode: 'NEUT%', lisCode: 'DIFF-NEU', name: 'Neutrofil Segmen', value: '61.4', unit: '%' },
      { rawCode: 'LYMPH%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '30.1', unit: '%' },
      { rawCode: 'MONO%', lisCode: 'DIFF-MON', name: 'Monosit', value: '6.8', unit: '%' },
    ],
    ...overrides,
  };
}

// Lightweight mock DOM replicating eLabkesda #tabel_detail structure
function createMockEl(tag: string, attrs: Record<string, string> = {}, text = '') {
  const events: string[] = [];
  const el: any = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    value: attrs.value ?? '',
    readOnly: 'readonly' in attrs,
    disabled: 'disabled' in attrs,
    textContent: text,
    title: '',
    style: { backgroundColor: '', borderColor: '', outline: '' },
    children: [] as any[],
    _attrs: attrs,
    _events: events,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    dispatchEvent(ev: { type: string }) {
      events.push(ev.type);
      return true;
    },
    querySelector(sel: string): any {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel: string): any[] {
      const out: any[] = [];
      const walk = (node: any) => {
        for (const ch of node.children) {
          if (matches(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

function matches(el: any, sel: string): boolean {
  if (sel === 'tr') return el.tagName === 'TR';
  if (sel === 'strong') return el.tagName === 'STRONG';
  if (sel === 'input[readonly]') return el.tagName === 'INPUT' && el.readOnly;
  if (sel === '[name^="LabDetail["][name$="][hasil]"]') {
    const n = el.getAttribute('name') || '';
    return n.startsWith('LabDetail[') && n.endsWith('][hasil]');
  }
  if (sel === 'input[name^="LabDetail["][name$="][satuan]"]') {
    const n = el.getAttribute('name') || '';
    return el.tagName === 'INPUT' && n.startsWith('LabDetail[') && n.endsWith('][satuan]');
  }
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === 'input[name="Pendaftaran[antrean]"]') {
    return el.tagName === 'INPUT' && el.getAttribute('name') === 'Pendaftaran[antrean]';
  }
  return false;
}

function buildMockElabkesdaDoc() {
  const root = createMockEl('div');
  const patientLabel = createMockEl(
    'label',
    { id: 'data_pasien' },
    'No. eRM: 0000000000586063\nNIK: 3214010508860008\nNama: DAPITSON\nJK: Laki-laki\nLahir: 05-08-1986'
  );
  const createdId = createMockEl('label', { id: 'created_id' }, '10742');
  const antrean = createMockEl('input', { name: 'Pendaftaran[antrean]', value: '0012' });
  const tbody = createMockEl('tbody', { id: 'tabel_detail' });

  const addHeaderRow = (id: string, text: string, asInput = false) => {
    const tr = createMockEl('tr', { id });
    const td = createMockEl('td');
    if (asInput) {
      td.children.push(createMockEl('input', { name: '', readonly: 'readonly', value: text }));
    } else {
      td.children.push(createMockEl('strong', {}, text));
    }
    tr.children.push(td);
    tbody.children.push(tr);
  };

  const inputsByKey: Record<string, any> = {};
  const addParamRow = (
    idx: number,
    key: string,
    label: string,
    satuan: string,
    opts?: { standalone?: boolean; type?: string; initial?: string }
  ) => {
    const tr = createMockEl('tr', { id: `tr_${idx}` });
    const td0 = createMockEl('td');
    if (opts?.standalone) {
      td0.children.push(createMockEl('strong', {}, label));
    } else {
      td0.children.push(createMockEl('input', { name: '', readonly: 'readonly', value: label }));
    }
    const td1 = createMockEl('td');
    td1.children.push(createMockEl('input', { name: `LabDetail[${idx}][tarif]`, readonly: 'readonly', value: '0' }));
    const td2 = createMockEl('td');
    const hasil = createMockEl('input', {
      name: `LabDetail[${idx}][hasil]`,
      type: opts?.type || 'number',
      value: opts?.initial ?? '',
    });
    td2.children.push(hasil);
    const td4 = createMockEl('td');
    td4.children.push(createMockEl('input', { name: `LabDetail[${idx}][satuan]`, value: satuan }));
    tr.children.push(td0, td1, td2, td4);
    tbody.children.push(tr);
    inputsByKey[key] = hasil;
  };

  // Hematologi section (like /laboratorium/edit/8028 & 8029)
  addHeaderRow('tr_1', 'HEMATOLOGI / (DARAH LENGKAP)');
  addParamRow(3, 'hem_hb', '\u2003↳ Hemoglobin', 'g/dL');
  addParamRow(5, 'hem_wbc', '\u2003↳ Leukosit', '10^3/µL');
  addParamRow(7, 'hem_rbc', '\u2003↳ Eritrosit', '10^6/µL');
  addParamRow(9, 'hem_hct', '\u2003↳ Hematokrit', '%');
  addParamRow(11, 'hem_plt', '\u2003↳ Trombosit', '10^3/µL');
  addHeaderRow('tr_13', '\u2003↳ Hitung Jenis Leukosit', true);
  addParamRow(15, 'hem_baso', '\u2003\u2003↳ Basofil', '%');
  addParamRow(17, 'hem_eo', '\u2003\u2003↳ Eosinofil', '%');
  addParamRow(19, 'hem_neut', '\u2003\u2003↳ Neutrofil', '%');
  addParamRow(21, 'hem_limf', '\u2003\u2003↳ Limfosit', '%');
  addParamRow(23, 'hem_mono', '\u2003\u2003↳ Monosit', '%');
  addParamRow(25, 'hem_mcv', '\u2003↳ MCV', 'fL');
  addParamRow(27, 'hem_mch', '\u2003↳ MCH', 'pg');
  addParamRow(29, 'hem_mchc', '\u2003↳ MCHC', 'g/dL');
  addParamRow(31, 'hem_led', '\u2003↳ Laju Endap Darah/BSE', 'mm/jam');

  // Standalone Kimia Klinik rows
  addParamRow(33, 'kim_ureum', 'KIMIA KLINIK / Ureum ', 'mg/dL', { standalone: true });
  addParamRow(35, 'kim_crea', 'KIMIA KLINIK / Creatinin ', 'mg/dL', { standalone: true });

  // Urin Lengkap with COLLIDING Leukosit & Eritrosit labels!
  addHeaderRow('tr_57', 'URIN LENGKAP / (URINALISA)');
  addParamRow(63, 'urin_dip_wbc', '\u2003\u2003↳ Leukosit', '', { type: 'text' });
  addHeaderRow('tr_87', '\u2003↳ Sedimen', true);
  addParamRow(89, 'urin_sed_wbc', '\u2003\u2003↳ Leukosit', '/LPB', { type: 'text' });
  addParamRow(91, 'urin_sed_rbc', '\u2003\u2003↳ Eritrosit', '/LPB', { type: 'text' });

  root.children.push(patientLabel, createdId, antrean, tbody);
  return { doc: root, inputsByKey };
}

test('buildAutofillEntry formats WBC/PLT 10^3/uL, 100% 5-part diff, and skips Background/QC', () => {
  assert.equal(formatPerUlTo10e3(7900), '7.900');
  assert.equal(formatPerUlTo10e3(211000), '211.000');

  const store = new BridgeStore(':memory:');
  store.saveLabResult(makeSysmexMsg(), false);
  store.saveLabResult(makeSysmexMsg({ sampleId: 'BACKGROUND', isQc: false }), false);
  store.saveLabResult(makeSysmexMsg({ sampleId: 'QC-61041101', isQc: true }), false);
  store.saveLabResult(makeSysmexMsg({ sampleId: 'qch 001', isQc: false }), false);

  const list = buildAutofillList(store.listResults(20));
  assert.equal(list.length, 2, 'Background and QC skipped; patient + suspicious qch kept');

  const dapitson = list.find((x) => x.nama === 'DAPITSON')!;
  assert.ok(dapitson);
  assert.equal(dapitson.noSampel, '012');
  assert.equal(dapitson.hematology?.hgb, '10.6');
  assert.equal(dapitson.hematology?.wbc10e3, '7.900');
  assert.equal(dapitson.hematology?.wbcPerUl, '7900');
  assert.equal(dapitson.hematology?.plt10e3, '211.000');
  assert.equal(dapitson.hematology?.mcv, '79.5');

  // 0 + 1 + 62 + 30 + 7 === 100 (neutrofil = segmen 61 + batang 1 = 62)
  const diffSum5 =
    Number(dapitson.hematology?.basofil) +
    Number(dapitson.hematology?.eosinofil) +
    Number(dapitson.hematology?.neutrofil) +
    Number(dapitson.hematology?.limfosit) +
    Number(dapitson.hematology?.monosit);
  assert.equal(diffSum5, 100);
  assert.equal(dapitson.hematology?.neutrofil, '62');
  assert.equal(dapitson.hematology?.neutrofilBatang, '1');
  assert.equal(dapitson.hematology?.neutrofilSegmen, '61');

  const qch = list.find((x) => x.rawSampleId === 'qch 001')!;
  assert.equal(qch.suspiciousQc, true);
  assert.ok(qch.notes.some((n) => n.includes('dicurigai QC')));
});

test('eLabkesda filler fills Hematologi without colliding with Urinalisa Leukosit/Eritrosit and supports Undo', () => {
  const store = new BridgeStore(':memory:');
  store.saveLabResult(makeSysmexMsg(), false);
  const sample = buildAutofillEntry(store.listResults(5)[0])!;

  const { doc, inputsByKey } = buildMockElabkesdaDoc();

  // Verify patient context & auto-match scoring
  const ctx = Filler.parsePatientContext(doc);
  assert.equal(ctx.nama, 'DAPITSON');
  assert.equal(ctx.antrean, '0012');
  assert.equal(Filler.scoreSampleMatch(sample, ctx).score, 100);
  assert.equal(
    Filler.scoreSampleMatch({ nama: 'DEDEH S', rawSampleId: 'DEDEH S 22A' }, { nama: 'DEDEH SETIAWATI' }).score,
    85
  );

  // Pre-fill Hemoglobin to verify overwriteExisting=false protects existing values
  inputsByKey.hem_hb.value = '11.1';

  const res = Filler.applySampleToForm(doc, sample, {
    wbcPltMode: '10e3',
    includeIndices: true,
    overwriteExisting: false,
  });

  // Hemoglobin was skipped because already filled
  assert.equal(inputsByKey.hem_hb.value, '11.1');
  assert.equal(res.skippedExisting.length, 1);

  // Other 12 Hematologi inputs filled accurately
  assert.equal(inputsByKey.hem_wbc.value, '7.900');
  assert.equal(inputsByKey.hem_rbc.value, '4.29');
  assert.equal(inputsByKey.hem_hct.value, '34.1');
  assert.equal(inputsByKey.hem_plt.value, '211.000');
  assert.equal(inputsByKey.hem_baso.value, '0');
  assert.equal(inputsByKey.hem_eo.value, '1');
  assert.equal(inputsByKey.hem_neut.value, '62');
  assert.equal(inputsByKey.hem_limf.value, '30');
  assert.equal(inputsByKey.hem_mono.value, '7');
  assert.equal(inputsByKey.hem_mcv.value, '79.5');
  assert.equal(inputsByKey.hem_mch.value, '24.6');
  assert.equal(inputsByKey.hem_mchc.value, '31.0');
  assert.equal(inputsByKey.hem_led.value, '', 'LED/BSE must never be filled');

  // CRITICAL: Urinalisa colliding Leukosit & Eritrosit MUST remain empty!
  assert.equal(inputsByKey.urin_dip_wbc.value, '', 'Urinalisa Dipstick Leukosit must not be touched');
  assert.equal(inputsByKey.urin_sed_wbc.value, '', 'Urinalisa Sedimen Leukosit must not be touched');
  assert.equal(inputsByKey.urin_sed_rbc.value, '', 'Urinalisa Sedimen Eritrosit must not be touched');

  // Verify input + change events were dispatched for eLabkesda hasChange(1)
  assert.deepEqual(inputsByKey.hem_wbc._events, ['input', 'change']);

  // Verify Undo restores every modified field
  const undo = Filler.undoLastFill(doc);
  assert.equal(undo.restored, 12);
  assert.equal(inputsByKey.hem_wbc.value, '');
  assert.equal(inputsByKey.hem_hb.value, '11.1');
});

test('eLabkesda filler also fills standalone Kimia Klinik rows (Ureum & Creatinin) from DiaSys R910', () => {
  const store = new BridgeStore(':memory:');
  store.saveLabResult(
    {
      instrumentId: 'diasys-r910-1',
      driver: 'diasys-r910',
      protocol: 'IDEE-ASCII',
      sampleId: 'DAPITSON',
      isQc: false,
      receivedAt: '2026-12-14T02:40:00.000Z',
      items: [
        { rawCode: 'URE', lisCode: 'UREUM', name: 'Ureum', value: '19.2', unit: 'mg/dL' },
        { rawCode: 'CRE', lisCode: 'KREA', name: 'Kreatinin', value: '0.95', unit: 'mg/dL' },
      ],
    },
    false
  );
  const sample = buildAutofillEntry(store.listResults(5)[0])!;
  const { doc, inputsByKey } = buildMockElabkesdaDoc();

  const res = Filler.applySampleToForm(doc, sample, { includeOther: true });
  assert.equal(res.filled.length, 2);
  assert.equal(inputsByKey.kim_ureum.value, '19.2');
  assert.equal(inputsByKey.kim_crea.value, '0.95');
});

test('eLabkesda autofill sends CBC only for Mindray BC-30 3-part and leaves all diff count fields blank', () => {
  const store = new BridgeStore(':memory:');
  store.saveLabResult(
    {
      instrumentId: 'mindray-bc20s-30s-1',
      driver: 'mindray-bc20s-30s',
      protocol: 'HL7-MLLP',
      sampleId: 'DAPITSON 012',
      isQc: false,
      receivedAt: '2026-12-17T03:00:00.000Z',
      items: [
        { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '13.5', unit: 'g/dL' },
        { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '7500', unit: '/mm3' },
        { rawCode: 'RBC', lisCode: 'ERI', name: 'Eritrosit', value: '4.50', unit: 'juta/mm3' },
        { rawCode: 'HCT', lisCode: 'HT', name: 'Hematokrit', value: '40.2', unit: '%' },
        { rawCode: 'PLT', lisCode: 'TROM', name: 'Trombosit', value: '250000', unit: '/mm3' },
        { rawCode: 'LYM%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '29.8', unit: '%' },
        { rawCode: 'MID%', lisCode: 'MID%', name: 'Mid Cells %', value: '7.3', unit: '%' },
        { rawCode: 'GRAN%', lisCode: 'GRAN%', name: 'Granulosit %', value: '62.9', unit: '%' },
      ],
    },
    false
  );
  const sample = buildAutofillEntry(store.listResults(5)[0])!;
  assert.equal(sample.hematology?.hgb, '13.5');
  assert.equal(sample.hematology?.limfosit, null);
  assert.equal(sample.hematology?.neutrofilSegmen, null);
  assert.equal(sample.hematology?.neutrofil, null);
  assert.equal(sample.hematology?.basofil, null);
  assert.equal(sample.hematology?.eosinofil, null);
  assert.equal(sample.hematology?.neutrofilBatang, null);
  assert.equal(sample.hematology?.monosit, null);

  const { doc, inputsByKey } = buildMockElabkesdaDoc();
  Filler.applySampleToForm(doc, sample, { wbcPltMode: '10e3' });
  assert.equal(inputsByKey.hem_hb.value, '13.5');
  assert.equal(inputsByKey.hem_limf.value, '');
  assert.equal(inputsByKey.hem_neut.value, '');
  assert.equal(inputsByKey.hem_baso.value, '');
  assert.equal(inputsByKey.hem_eo.value, '');
  assert.equal(inputsByKey.hem_mono.value, '');
});
