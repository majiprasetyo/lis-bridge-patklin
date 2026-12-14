# Mindray BC-5150 (3107 Platform) — HL7 v2.3.1 (MLLP) Interface Reference

Extracted from official *Mindray 3107 HL7 Communication Protocol (`Z-110-002557-002-2.0`)*.

## Connection & Setup
- **Protocol:** HL7 v2.3.1 over **MLLP** (`<VT>` `0x0B` ... `<FS><CR>` `0x1C 0x0D`), UTF-8 (`MSH-18 = UNICODE`).
- **Transport:** TCP/IP Ethernet LAN. On the BC-5150 touchscreen (`Protocol Setup`), only the analyzer's own static IP is configured (`192.168.10.30` / `255.255.255.0`); the analyzer acts as **TCP Server** on port **`5100`**, and `lis-bridge-patklin` connects as **`tcp-client`** with auto-reconnect.
- **Recommended BC-5150 Settings:**
  - `Comm Protocol`: `HL7`
  - Enable `ACK Synchronous Transmission` (`ACK Overtime: 10 Second`)
  - Enable `Auto Communicate` and `Auto Retransmit`
  - Disable `Auto Fetch Info From LIS` (unless bidirectional `ORM^O01` worklist is needed) and `Transmit as Print Bitmap Data`
- **Escape Sequence Decoding (Section 3):**
  - `\F\` → `|`, `\S\` → `^`, `\T\` → `&`, `\R\` → `~`, `\E\` → `\`, `\.br\` → `\n`

## Message Flow (Section 4 & 5)
- **Sample Result (`ORU^R01` → `ACK^R01`):** `MSH-11 = P`, `OBR-4 = 00001^Automated Count^99MRC`, Sample ID in `OBR-3`, analysis time in `OBR-7`.
- **QC Result (`ORU^R01` → `ACK^R01`):** `MSH-11 = Q`, `OBR-4 = 00003^LJ QCR^99MRC`. `ACK^R01` MUST mirror `MSH-11 = Q` and `MSH-10` into `MSA-2`.
- **Bidirectional Worklist (`ORM^O01` → `ORR^O02`):** `Test Mode` (`08003^Test Mode^99MRC`) uses `"CBC"` or `"CBC+5DIFF"`.

## OBX-3 Authoritative LOINC / 99MRC Coding (Section 5.8, Pages 19–22)
Per Table 4-7, **`OBX-3.1` (ID) + `OBX-3.3` (EncodeSys)** are the authoritative identifiers (Name is descriptive):
- **Core CBC:** `6690-2` (`WBC`, `10*9/L`), `789-8` (`RBC`, `10*12/L`), `718-7` (`HGB`, `g/L` or `g/dL`), `4544-3` (`HCT`, `%`), `777-3` (`PLT`, `10*9/L`), `787-2` (`MCV`), `785-6` (`MCH`), `786-4` (`MCHC`), `788-0` (`RDW-CV`), `21000-5` (`RDW-SD`), `32623-1` (`MPV`), `32207-3` (`PDW`), `10002` (`PCT`), `10013` (`PLCC`), `10014` (`PLCR`).
- **5-Part Differential (`%` and `#`):**
  - `706-2` (`BAS%`), `704-7` (`BAS#`)
  - `770-8` (`NEU%`), `751-8` (`NEU#`)
  - `713-8` (`EOS%`), `711-2` (`EOS#`)
  - `736-9` (`LYM%`), `731-0` (`LYM#`)
  - `5905-5` (`MON%`), `742-7` (`MON#`)
- **RUO / QC-Specific (ignore for patient LIS):** `26477-0` (`*ALY#`), `13046-8` (`*ALY%`), `10000` (`*LIC#`), `10001` (`*LIC%`), `10003`–`10006` (`GRAN-X`, `GRAN-Y`, `GRAN-Y(W)`, `WBC-MCV`).
- **Binary / Bitmap Histograms & Scattergrams (auto-skipped):** `OBX-2 = ED` and codes `15000`–`15204` (including `15008` WBC BMP and `15200`–`15202` WBC DIFF Scattergram BMP/BIN).
- **Morphology / Alert Flags (`OBX-2 = IS`, `T`/`F`):** `12011`–`12016`, `12045`–`12052`, `34165-1`, `15192-8` → appended to `comments` when `T`.
