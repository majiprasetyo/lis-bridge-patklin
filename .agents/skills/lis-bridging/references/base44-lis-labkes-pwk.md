# Base44 LIS Integration Reference — LIS Lab Klinik Labkes PWK

Inspected from Base44 App `6b0ce9fc5451317d3ec83bb2` (**LIS Lab Klinik Labkes PWK**).

## REST API Pattern & Auth
- **Base URL:** `https://lis-lab-klinik-labkes-pwk.base44.app/api/entities`
- **Headers:**
  - `Authorization: Bearer <PERSONAL_ACCESS_TOKEN>`
  - `Content-Type: application/json`
- **Filter Query:** `GET /api/entities/{EntityName}?q=<JSON>&limit=50`
- **Create / Update:** `POST /api/entities/{EntityName}` and `PUT /api/entities/{EntityName}/{id}`

## Entities Used by LIS Bridge

### 1. Lookup Sample → Order (`Specimen` & `Order`)
1. Search `Specimen` by `{"barcode": "<sampleId>"}` → get `order_id`, `no_lab`, `jenis_spesimen`.
2. Fallback: search `Order` by `{"no_lab": "<sampleId>"}` → get `id` (`order_id`), `no_lab`, `patient_id`, `nama_pasien`, `tgl_lahir` (`YYYY-MM-DD`), `jenis_kelamin` (`L` | `P`), `prioritas` (`rutin` | `cito`), `status`.

### 2. Order Items (`OrderItem`)
- Search by `{"order_id": "<order.id>"}`.
- Key fields: `id`, `order_id*`, `no_lab*`, `test_kode*`, `test_nama*`, `bagian`, `status` (`menunggu | diperiksa | diverifikasi | divalidasi`).

### 3. Writing Lab Results (`Result`)
Required fields marked `*`:
- `order_item_id*`: `OrderItem.id`
- `order_id*`: `Order.id`
- `patient_id`: `Order.patient_id`
- `no_lab*`: `Order.no_lab`
- `test_kode*`: `OrderItem.test_kode`
- `test_nama*`: `OrderItem.test_nama`
- `bagian`: `OrderItem.bagian`
- `nilai_angka`: number (when numeric)
- `nilai_teks`: string (when qualitative or display value)
- `satuan`: string
- `flag`: **Strict enum** `N | L | H | LL | HH | kritis`
  - Map analyzer flags: `<` → `L`, `>` → `H`, `A`/`POS` → `H`, `LL`/`HH` preserved, default `N`.
- `is_kritis`: boolean (`true` if `flag` is `kritis`, `LL`, or `HH`)
- `alat`: instrument name (e.g. `Sysmex XN-330 (Hematologi)`)
- `lot_reagen`: optional lot number (e.g. `LotNo` from SD Biosensor F200 `NTE`)
- `catatan`: comments / analytical flags
- `pemeriksa_email`: configured bridge service email
- `waktu_hasil`: ISO 8601 date-time
- `status*`: always `"diperiksa"` from bridging (never auto-verify or auto-validate!)
- `versi`: `1`

## Clinical Safety Guards
- **Never overwrite verified/validated results:** Before creating/updating `Result`, query existing `Result` for `order_id`. If an existing record for `order_item_id` has `status` in `["diverifikasi", "divalidasi"]`, skip updating it.
- **Update status cleanly:** Only advance `OrderItem.status` from `menunggu` → `diperiksa`, and `Order.status` from `diterima` / `sampling` → `diperiksa`.
- **DiaSys respons®910 IDEE Reverse-Mapping:** Map `Order.jenis_kelamin` (`L` → `M`, `P` → `F`), `Order.tgl_lahir` (`YYYY-MM-DD` → `YYYYMMDD`), `Order.prioritas` (`cito` → `S`, `rutin` → `R`), and reverse-map `OrderItem.test_kode` back to the 3-char DiaSys R910 `Host reference` code via `config/test-mappings.json`.
