# LIS Bridge Patklin — Aplikasi Bridging Multi-Alat Laboratorium Klinik

Middleware lokal berbasis **Node.js 24 + TypeScript (native execution) + SQLite built-in** untuk menjembatani berbagai alat laboratorium klinik ke aplikasi **LIS** melalui 1 format JSON terstandar, lengkap dengan **Raw Traffic Logger**, **Outbox Retry Queue**, dan **Web Dashboard Monitoring**.

## Alat yang Sudah Didukung

| Alat | Bidang | Transport | Protokol | Arah |
| :--- | :--- | :--- | :--- | :--- |
| **Sysmex XN-330** | Hematologi (5-Part) | TCP/IP | ASTM E1381/E1394 (`XN-L ASTM`) | Unidirectional + Filter QC |
| **Mindray BC-20s / BC-30s** | Hematologi (3-Part) | TCP/IP | HL7 v2.3.1 over MLLP (`UNICODE`) | **Bidirectional** (`ORM^O01`/`ORR^O02` + `ORU^R01` + Filter QC) |
| **DiaSys respons®910** | Kimia Klinik | TCP/IP (Server/Client) | ASTM E1381/E1394 (`ASTM/ISO`) | **Bidirectional** (IDEE Host Query + Result) |
| **SD Biosensor STANDARD F200** | Imunologi / FIA | TCP/IP | HL7 v2.6 (IHE PCD-01) over MLLP | Unidirectional + Auto ACK |
| **Mindray UA-600 / UA-600T** | Urinalisis | RS-232C (`8-O-1` Odd, Null-Modem) / RS232-to-TCP | Raw ASCII TAB-delimited (Bab 9 Tabel 9.2) | Unidirectional (10–11 param U-11) |

---

## 1. Jalankan & Uji Coba di Laptop Developer

Prasyarat: **Node.js v24+** (sudah termasuk `node:sqlite` dan native TypeScript runner—tidak perlu build step).

```powershell
# 1. Jalankan automated test seluruh 5 alat (ASTM, Bidirectional IDEE, HL7 MLLP, Bidirectional BC-20s/30s, ASCII)
node --test tests/unit.test.ts tests/e2e.test.ts tests/base44.e2e.test.ts

# 2. Jalankan aplikasi bridging + dashboard web (http://localhost:3000)
node src/index.ts
```

Buka browser ke `http://localhost:3000`, lalu coba kirim data simulasi dari terminal lain:

```powershell
node simulators/sim-sysmex-xn330.ts LAB-HEM-001
node simulators/sim-mindray-bc20s-30s.ts LAB-BC30-001
node simulators/sim-diasys-r910.ts 0042250371
node simulators/sim-sdbiosensor-f200.ts LAB-IMU-200
node simulators/sim-mindray-ua600.ts LAB-URN-600
```

> Untuk menguji **Bidirectional IDEE DiaSys respons®910**, daftarkan dulu barcode `0042250371` di tab **Order IDEE (DiaSys R910)** pada dashboard web, lalu jalankan `node simulators/sim-diasys-r910.ts 0042250371`.

---

## 2. Push ke GitHub

```powershell
git init
git add .
git commit -m "Initial LIS Bridge Patklin (Sysmex XN-330, DiaSys R910, SD Biosensor F200, Mindray UA-600T)"
git branch -M main
git remote add origin https://github.com/<USERNAME_KAMU>/lis-bridge-patklin.git
git push -u origin main
```

File rahasia/lokal (`data/*.db`, `config/instruments.json`, `config/test-mappings.json`) sudah otomatis di-ignore oleh `.gitignore`.

---

## 3. Deploy di Komputer Patklin (Windows)

1. Install **Node.js v24 LTS** dan **Git** di komputer Patklin.
2. Clone repository:
   ```powershell
   git clone https://github.com/<USERNAME_KAMU>/lis-bridge-patklin.git
   cd lis-bridge-patklin
   ```
3. Salin file konfigurasi contoh dan sesuaikan dengan IP LAN / port / API LIS Patklin:
   ```powershell
   copy config\instruments.example.json config\instruments.json
   copy config\test-mappings.example.json config\test-mappings.json
   ```
4. *(Khusus jika Mindray UA-600/T dicolok langsung pakai kabel USB-to-RS232 COM port)*:
   ```powershell
   npm install serialport
   ```
   Lalu ubah `transport` Mindray UA-600 di `config/instruments.json` menjadi `"serial"` dan sesuaikan `"path": "COM3"` serta `"baudRate"`.
5. Buka Windows Firewall untuk port TCP alat (`5100`, `5150`, `6669`, `5200`, `5300`) dan port dashboard (`3000`).
6. Jalankan aplikasi (atau jadikan Windows Service otomatis saat PC menyala menggunakan **NSSM** / **PM2**):
   ```powershell
   node src/index.ts
   ```

---

## 4. Integrasi Langsung ke LIS Base44 (`LIS Lab Klinik Labkes PWK`)

Aplikasi ini sudah mendukung **mode native Base44 (`"mode": "base44"`)** yang langsung terhubung ke REST API Entity Base44 milikmu:
`https://lis-lab-klinik-labkes-pwk.base44.app/api/entities/{EntityName}`

### Langkah Setup di Base44:
1. Di Dashboard Base44 (`API` → `+ Create access token`), buat **Personal Access Token**.
2. Salin `config\instruments.example.json` → `config\instruments.json`, lalu isi `lis.apiKey` dengan token tersebut (atau lewat environment variable `BASE44_TOKEN`).
3. Sesuaikan `lisCode` di `config\test-mappings.json` agar persis sama dengan nilai field **`kode`** pada entity **`Test`** di Base44 (misal jika di Base44 kode Glukosa adalah `GLU` bukan `KIM_GLU`, ubah `"lisCode": "GLU"`).

### Alur Otomatis Saat Hasil Masuk dari Alat:
1. Mencari `Specimen` berdasarkan `barcode` (fallback ke `Order.no_lab` jika tidak ada di `Specimen`).
2. Mengambil daftar `OrderItem` dan mencocokkan `test_kode` dengan hasil alat.
3. Membuat/memperbarui record di entity **`Result`** (`status: "diperiksa"`, flag terpetakan ke enum `N | L | H | LL | HH | kritis`) — **tidak pernah menimpa** hasil yang sudah berstatus `diverifikasi` atau `divalidasi`.
4. Memperbarui status `OrderItem` & `Order` menjadi `diperiksa`, agar analis/dokter Patklin tinggal melakukan verifikasi & validasi di UI LIS Base44.
5. Khusus **DiaSys respons®910 (IDEE Host Query)**: bridge otomatis membaca `Specimen`/`Order`/`OrderItem` berstatus `menunggu` dari Base44 lalu mengirim order tes balik ke alat lewat ASTM.

### QC otomatis ke Bahan QC (`forwardQcResults: true`)
Hasil QC dari alat dicatat sebagai run QC pada **Bahan QC** yang kode tes, level dan nomor lotnya sama.
- Bila alat mengirim nomor lot (Mindray BS-240: kolom lot di menu QC alat), hanya Bahan QC dengan lot itu yang dipakai.
  Lot lama tidak dipakai lagi, karena mean/SD-nya berbeda.
- **Lot baru belum terdaftar?** Bridge mendaftarkannya otomatis (status *baseline*) dengan mean/SD target yang
  diisikan di alat, nama bahan dari nama kontrol (mis. `CCM Lv1`), dan alat = nama alat di bridge. Periksa dan
  lengkapi isiannya di menu Bahan QC. Matikan dengan `"autoCreateQcMaterial": false` di `lis`.
- Bila tetap gagal, pesan di dashboard menyebut sebabnya per tes (lot belum terdaftar, level belum ada,
  isian Alat tidak cocok, atau Bahan QC ganda).

---

## Custom AI Agent Skill
Proyek ini menyertakan skill khusus di `.agents/skills/lis-bridging/SKILL.md` beserta referensi teknis per alat di folder `references/`. Saat membuka folder ini sebagai workspace di Antigravity/IDE, AI agent akan otomatis mengetahui aturan protokol dan cara menambah driver alat lab baru.
