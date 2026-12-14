# Ekstensi Autofill 1-Klik — LIS Bridge Patklin → eLabkesda Purwakarta

Ekstensi lokal Chrome / Edge (Manifest V3) untuk mengisi hasil pemeriksaan alat laboratorium (Sysmex XN-330, Mindray BC-5150, Mindray BC-20s/30s, DiaSys R910, dll.) dari **LIS Bridge Patklin** (`http://localhost:3000`) ke form **Ubah Data Laboratorium** di `https://elabkesda-purwakarta.epuskesmas.id/laboratorium/edit/*`.

## Prinsip Keamanan Klinis
- **TIDAK pernah auto-simpan** — ekstensi tidak pernah menekan tombol `Update`, `Selesai`, atau `Hapus`. Analis wajib memeriksa angka & switch `Normal / Tidak Normal` lalu klik **Update** sendiri.
- **Anti salah kolom** — kolom `Leukosit` dan `Eritrosit` di bagian **Hematologi** dipisahkan secara ketat dari `Leukosit` / `Eritrosit` pada **Urin Lengkap / Sedimen**.
- **Anti timpa tidak sengaja** — secara default hanya mengisi kolom yang masih kosong (centang *"Timpa yg terisi"* hanya jika memang ingin mengganti nilai lama), serta tersedia tombol **Undo** 1-klik.
- **Hitung Jenis 100%** — untuk alat 5-part (Sysmex XN-330 / Mindray BC-5150), total `Basofil + Eosinofil + Neutrofil + Limfosit + Monosit` dibulatkan tepat `100%`. Untuk alat 3-part, hitung jenis dibiarkan kosong untuk diisi manual.

## Cara Pasang (1x Saja di Chrome / Edge)
1. Buka `chrome://extensions` (Google Chrome) atau `edge://extensions` (Microsoft Edge).
2. Aktifkan **Developer mode / Mode pengembang** (pojok kanan atas atau panel kiri).
3. Klik **Load unpacked / Muat yang belum dikemas**.
4. Pilih folder ini: `extensions/elabkesda-autofill`.
5. Selesai! Pastikan aplikasi **LIS Bridge Patklin** (`http://localhost:3000`) sedang aktif.

## Cara Pakai Harian
1. Login ke eLabkesda seperti biasa, buka pasien → klik **Ubah** (halaman `/laboratorium/edit/...`).
2. Klik tombol mengambang **`LIS Bridge • Autofill`** di pojok kanan bawah (atau klik ikon ekstensi di toolbar).
3. Sampel dari alat yang namanya cocok dengan pasien otomatis muncul paling atas bertanda **Cocok Nama**.
4. Klik **`Isi Form`** — kolom yang terisi akan disorot hijau (atau merah muda jika di luar rentang normal).
5. Periksa seluruh angka dan switch `Status`, lalu klik **`Update`** seperti biasa.
