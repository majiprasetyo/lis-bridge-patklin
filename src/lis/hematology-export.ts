import ExcelJS from 'exceljs';
import type { NormalizedLabMessage } from '../types.ts';
import {
  HEMATOLOGY_CORE_PARAMS,
  HEMATOLOGY_DIFF_PARAMS,
  extractHematologyRowFromMessage,
  type ExtractedHematologyRow,
} from './hematology-rules.ts';

export interface SkippedEntry {
  timestamp: Date;
  dateStr: string;
  timeStr: string;
  noSampel: string;
  nama: string;
  kind: 'background' | 'qc';
  reason: string;
}

export interface HematologyExportSummary {
  dateRange: { from: string | null; to: string | null };
  processedCount: number;
  skippedBackgroundCount: number;
  skippedNonBackgroundCount: number;
  invalidValueSamples: Array<{ date: string; time: string; noSampel: string; nama: string; details: string[] }>;
  suspiciousQcSamples: Array<{ date: string; time: string; noSampel: string; nama: string }>;
  outOfRangeSamples: Array<{ date: string; time: string; noSampel: string; nama: string; params: string[] }>;
  anomalySamples: Array<{ date: string; time: string; noSampel: string; nama: string; details: string[] }>;
  reminder: string;
}

export interface HematologyExportOptions {
  fromDate?: string; // YYYY-MM-DD (inclusive)
  toDate?: string; // YYYY-MM-DD (inclusive)
}

function ymdToExcelDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
};

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F4E78' },
};

const PINK_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFC7CE' },
};

const YELLOW_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFF2CC' },
};

export function prepareHematologyDataset(
  messages: NormalizedLabMessage[],
  options: HematologyExportOptions = {}
): {
  processed: ExtractedHematologyRow[];
  skipped: SkippedEntry[];
  summary: HematologyExportSummary;
} {
  const processed: ExtractedHematologyRow[] = [];
  const skipped: SkippedEntry[] = [];

  const fromDate = options.fromDate?.trim() || undefined;
  const toDate = options.toDate?.trim() || undefined;

  for (const msg of messages) {
    const { skipDecision, row } = extractHematologyRowFromMessage(msg);
    if (fromDate && row.dateStr < fromDate) continue;
    if (toDate && row.dateStr > toDate) continue;

    if (skipDecision.skip) {
      skipped.push({
        timestamp: row.timestamp,
        dateStr: row.dateStr,
        timeStr: row.timeStr,
        noSampel: row.noSampel || msg.sampleId,
        nama: row.nama,
        kind: skipDecision.kind,
        reason: skipDecision.reason,
      });
    } else {
      processed.push(row);
    }
  }

  // Sort oldest -> newest by date & time (never merge or drop duplicates)
  const sortOldestFirst = (a: { dateStr: string; timeStr: string; timestamp: Date }, b: { dateStr: string; timeStr: string; timestamp: Date }) => {
    if (a.dateStr !== b.dateStr) return a.dateStr.localeCompare(b.dateStr);
    if (a.timeStr !== b.timeStr) return a.timeStr.localeCompare(b.timeStr);
    return a.timestamp.getTime() - b.timestamp.getTime();
  };
  processed.sort(sortOldestFirst);
  skipped.sort(sortOldestFirst);

  const allDates = [...processed.map((r) => r.dateStr), ...skipped.map((s) => s.dateStr)].sort();
  const skippedBackgroundCount = skipped.filter((s) => s.kind === 'background').length;
  const skippedNonBackgroundCount = skipped.filter((s) => s.kind !== 'background').length;

  const invalidValueSamples = processed
    .filter((r) => r.invalidParams.length > 0)
    .map((r) => ({ date: r.dateStr, time: r.timeStr, noSampel: r.noSampel, nama: r.nama, details: r.invalidParams }));

  const suspiciousQcSamples = processed
    .filter((r) => r.suspiciousQc)
    .map((r) => ({ date: r.dateStr, time: r.timeStr, noSampel: r.noSampel, nama: r.nama }));

  const outOfRangeSamples = processed
    .map((r) => {
      const params: string[] = [];
      for (const p of HEMATOLOGY_CORE_PARAMS) {
        if (r.outOfRange[p.key] && r.values[p.key] !== null) {
          params.push(`${p.shortLabel}=${r.values[p.key]}`);
        }
      }
      return { date: r.dateStr, time: r.timeStr, noSampel: r.noSampel, nama: r.nama, params };
    })
    .filter((x) => x.params.length > 0);

  const anomalySamples = processed
    .filter((r) => r.anomalies.length > 0)
    .map((r) => ({ date: r.dateStr, time: r.timeStr, noSampel: r.noSampel, nama: r.nama, details: r.anomalies }));

  return {
    processed,
    skipped,
    summary: {
      dateRange: {
        from: allDates.length > 0 ? allDates[0] : null,
        to: allDates.length > 0 ? allDates[allDates.length - 1] : null,
      },
      processedCount: processed.length,
      skippedBackgroundCount,
      skippedNonBackgroundCount,
      invalidValueSamples,
      suspiciousQcSamples,
      outOfRangeSamples,
      anomalySamples,
      reminder:
        'Hasil dari alat bersifat otomatis dan perlu diperiksa kembali sebelum verifikasi dokter. Hitung jenis 5-part (Sysmex XN-330 / Mindray BC-5150) dibulatkan total tepat 100%; untuk 3-part (Mindray BC-30) Limfosit (LYM%) & Neutrofil Segmen (GRAN%) dibulatkan ke bilangan bulat, sedangkan Basofil/Eosinofil/Batang/Monosit diisi manual.',
    },
  };
}

export async function buildHematologyExcelBuffer(
  messages: NormalizedLabMessage[],
  options: HematologyExportOptions = {}
): Promise<{ buffer: Buffer; summary: HematologyExportSummary }> {
  const { processed, skipped, summary } = prepareHematologyDataset(messages, options);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'LIS Bridge Patklin';
  wb.created = new Date();

  // ── Sheet 1: Hasil_LIS ──
  const ws = wb.addWorksheet('Hasil_LIS', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = [
    { header: 'Tanggal', key: 'tanggal', width: 13 },
    { header: 'Jam', key: 'jam', width: 8 },
    { header: 'No. Sampel', key: 'noSampel', width: 22 },
    { header: 'Nama', key: 'nama', width: 28 },
    { header: HEMATOLOGY_CORE_PARAMS[0].header, key: 'hgb', width: 20 },
    { header: HEMATOLOGY_CORE_PARAMS[1].header, key: 'wbc', width: 26 },
    { header: HEMATOLOGY_CORE_PARAMS[2].header, key: 'plt', width: 28 },
    { header: HEMATOLOGY_CORE_PARAMS[3].header, key: 'rbc', width: 28 },
    { header: HEMATOLOGY_CORE_PARAMS[4].header, key: 'hct', width: 18 },
    { header: HEMATOLOGY_DIFF_PARAMS[0].header, key: 'basofil', width: 13 },
    { header: HEMATOLOGY_DIFF_PARAMS[1].header, key: 'eosinofil', width: 14 },
    { header: HEMATOLOGY_DIFF_PARAMS[2].header, key: 'neutrofilBatang', width: 21 },
    { header: HEMATOLOGY_DIFF_PARAMS[3].header, key: 'neutrofilSegmen', width: 21 },
    { header: HEMATOLOGY_DIFF_PARAMS[4].header, key: 'limfosit', width: 14 },
    { header: HEMATOLOGY_DIFF_PARAMS[5].header, key: 'monosit', width: 14 },
    { header: 'Catatan', key: 'catatan', width: 42 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = THIN_BORDER;
  });

  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: 16 },
  };

  for (const rowData of processed) {
    const row = ws.addRow({
      tanggal: ymdToExcelDate(rowData.dateStr),
      jam: rowData.timeStr,
      noSampel: rowData.noSampel || null,
      nama: rowData.nama || null,
      hgb: rowData.values.hgb,
      wbc: rowData.values.wbc,
      plt: rowData.values.plt,
      rbc: rowData.values.rbc,
      hct: rowData.values.hct,
      basofil: rowData.diffValues.basofil,
      eosinofil: rowData.diffValues.eosinofil,
      neutrofilBatang: rowData.diffValues.neutrofilBatang,
      neutrofilSegmen: rowData.diffValues.neutrofilSegmen,
      limfosit: rowData.diffValues.limfosit,
      monosit: rowData.diffValues.monosit,
      catatan: rowData.notes.join('; ') || '',
    });

    row.height = 20;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { name: 'Arial', size: 10 };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 1 || colNumber === 2 ? 'center' : colNumber >= 5 && colNumber <= 15 ? 'right' : 'left',
      };
    });

    row.getCell(1).numFmt = 'dd-mm-yyyy';

    // Yellow highlight for empty No. Sampel / Nama
    if (!rowData.noSampel) {
      row.getCell(3).fill = YELLOW_FILL;
    }
    if (!rowData.nama) {
      row.getCell(4).fill = YELLOW_FILL;
    }

    // Core parameter cells (columns 5..9): pink if out of normal range, yellow if empty
    HEMATOLOGY_CORE_PARAMS.forEach((param, idx) => {
      const cell = row.getCell(5 + idx);
      const val = rowData.values[param.key];
      if (val === null || val === undefined) {
        cell.fill = YELLOW_FILL;
      } else {
        if (param.roundToInt) {
          cell.numFmt = '#,##0';
        }
        if (rowData.outOfRange[param.key]) {
          cell.fill = PINK_FILL;
          cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF9C0006' } };
        }
      }
    });

    // Diff count cells (columns 10..15): integer normalized to total 100% for Sysmex XN-330; yellow if empty (e.g. 3-part Mindray)
    HEMATOLOGY_DIFF_PARAMS.forEach((dp, idx) => {
      const cell = row.getCell(10 + idx);
      const val = rowData.diffValues[dp.key];
      if (val === null || val === undefined) {
        cell.fill = YELLOW_FILL;
      } else {
        cell.numFmt = '0';
        if (rowData.diffOutOfRange[dp.key]) {
          cell.fill = PINK_FILL;
          cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF9C0006' } };
        }
      }
    });
  }

  // Legend & notes below the table
  const legendStartRow = ws.rowCount + 2;

  const legPink = ws.getRow(legendStartRow);
  legPink.getCell(1).value = 'Keterangan';
  legPink.getCell(1).font = { name: 'Arial', size: 10, bold: true };
  legPink.getCell(2).value = '';
  legPink.getCell(2).fill = PINK_FILL;
  legPink.getCell(2).border = THIN_BORDER;
  legPink.getCell(3).value =
    'Merah muda = Di luar rentang normal (Hb 12-16; Leukosit 4.000-10.000; Trombosit 150.000-400.000; Eritrosit 4,0-5,5; Hematokrit 35-48; Bas 0; Eos 1-6; Batang 3-6; Segmen 40-70; Limf 20-45; Mono 2-10)';
  legPink.getCell(3).font = { name: 'Arial', size: 9 };

  const legYellow = ws.getRow(legendStartRow + 1);
  legYellow.getCell(2).value = '';
  legYellow.getCell(2).fill = YELLOW_FILL;
  legYellow.getCell(2).border = THIN_BORDER;
  legYellow.getCell(3).value =
    'Kuning = Sel kosong / identitas tidak lengkap / nilai tidak valid dari alat (***** atau +++++), cek manual';
  legYellow.getCell(3).font = { name: 'Arial', size: 9 };

  const legDiff = ws.getRow(legendStartRow + 2);
  legDiff.getCell(3).value =
    'Hitung jenis 5-part (Sysmex XN-330 / Mindray BC-5150) dibulatkan total tepat 100% (sisa <100 masuk Neutrofil Batang; lebih >100 dikurangi dari Neutrofil Segmen). Untuk 3-part (Mindray BC-30), Limfosit (LYM%) & Neutrofil Segmen (GRAN%) dibulatkan ke bilangan bulat; Basofil/Eosinofil/Batang/Monosit diisi manual. Hasil alat bersifat otomatis dan perlu diperiksa sebelum verifikasi dokter.';
  legDiff.getCell(3).font = { name: 'Arial', size: 9, italic: true };

  // ── Sheet 2: Dilewati ──
  const wsSkip = wb.addWorksheet('Dilewati', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  wsSkip.columns = [
    { header: 'Tanggal', key: 'tanggal', width: 13 },
    { header: 'Jam', key: 'jam', width: 8 },
    { header: 'No. Sampel', key: 'noSampel', width: 22 },
    { header: 'Nama', key: 'nama', width: 28 },
    { header: 'Alasan', key: 'alasan', width: 42 },
  ];

  const skipHeader = wsSkip.getRow(1);
  skipHeader.height = 24;
  skipHeader.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = THIN_BORDER;
  });

  wsSkip.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: 5 },
  };

  // Group Background rows as 1 summary row per date
  const bgByDate = new Map<string, number>();
  const nonBgSkipped: SkippedEntry[] = [];
  for (const s of skipped) {
    if (s.kind === 'background') {
      bgByDate.set(s.dateStr, (bgByDate.get(s.dateStr) ?? 0) + 1);
    } else {
      nonBgSkipped.push(s);
    }
  }

  for (const [dateStr, count] of Array.from(bgByDate.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const row = wsSkip.addRow({
      tanggal: ymdToExcelDate(dateStr),
      jam: '-',
      noSampel: 'Background',
      nama: '',
      alasan: `Background (${count} baris dilewati pada tanggal ini)`,
    });
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.font = { name: 'Arial', size: 10 };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: col <= 2 ? 'center' : 'left' };
    });
    row.getCell(1).numFmt = 'dd-mm-yyyy';
  }

  for (const s of nonBgSkipped) {
    const row = wsSkip.addRow({
      tanggal: ymdToExcelDate(s.dateStr),
      jam: s.timeStr,
      noSampel: s.noSampel,
      nama: s.nama,
      alasan: s.reason,
    });
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.font = { name: 'Arial', size: 10 };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: col <= 2 ? 'center' : 'left' };
    });
    row.getCell(1).numFmt = 'dd-mm-yyyy';
  }

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    summary,
  };
}
