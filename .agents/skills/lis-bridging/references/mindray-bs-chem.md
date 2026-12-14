# Mindray BS-Series Chemistry Analyzer — LIS Interface Reference

Source: **LIS Interface Manual — Chemistry Analyzer**, `P/N: 046-000978-00(3.0)` (Issued 2014-12).
Applies to Mindray BS-series automated clinical chemistry analyzers (BS-120, BS-200, BS-200E, BS-230, BS-240, BS-380, BS-400, BS-480, BS-800).

## 1. Supported Protocols (TCP/IP)
- **Part 1 — HL7 v2.3.1 over MLLP** *(Recommended default in `lis-bridge-patklin`)*
  - Framing: `<0x0B>` (`<VT>`) + segments separated by `<0x0D>` (`<CR>`) + `<0x1C><0x0D>` (`<FS><CR>`)
  - Default bridge port: **TCP `5250`** (`tcp-server` — analyzer connects to PC `192.168.10.10:5250`; `tcp-client` also supported if analyzer acts as server).
- **Part 2 — ASTM E1394-97** *(Optional: set `options.protocol: "astm"` in `config/instruments.json`)*
  - Framing: `<ENQ>`/`<ACK>`/`<STX>FN<FRAME><CR><ETX|ETB><CS><CR><LF>`/`<EOT>`

## 2. HL7 v2.3.1 Message Types & Segment Map
| Flow | Messages | Notes |
|---|---|---|
| Push Results | `ORU^R01` → `ACK^R01` | `MSH-16`: `0` = Sample result (`MSH+PID+OBR+{OBX}`), `1` = Calibration (`MSH+OBR`, skipped), `2` = QC (`MSH+OBR`, logged as QC only). `MSA|AA|<MSH-10>|Message accepted|||0`. |
| Host Query (Bidirectional) | `QRY^Q02` → `QCK^Q02` + `DSR^Q03` → `ACK^Q03` | `QRD-8` = Sample Barcode (empty = group query). Reply `QAK|SR|NF` if not found; otherwise `QCK^Q02` (`QAK|SR|OK`) + `DSR^Q03` (`DSP|1..28`, `DSP|29+` = `TestID^^^`, `DSC|`). Do not reply to `ACK^Q03`. |

### Key Result Fields (`MSH-16 = 0`)
- `PID-2`: Patient ID; `PID-5`: Patient Name; `PID-7`: DOB (`YYYYMMDDHHMMSS`); `PID-8`: Sex (`M`/`F`/`O`/`U`).
- `OBR-2`: Sample Barcode (primary `sampleId`); `OBR-3`: Sample ID (fallback); `OBR-7`: Test Date/Time; `OBR-15`: Sample Type (`serum`, `plasma`, `urine`).
- `OBX-2`: `NM` (numeric) / `ST` (qualitative); `OBX-3`: Test No./ID; `OBX-4`: Test Name (`TBil`, `ALT`, `AST`, `GLU`, `UREA`, `CREA`, etc.); `OBX-5`: Value (for `SI` Serum Index = `L^H^I`); `OBX-6`: Units; `OBX-7`: Reference Range; `OBX-8`: Abnormal Flag (`L`/`H`/`N`); `OBX-9`: Qualitative probability (`Negative-`, `Positive+`); `OBX-14`: Test Date/Time.
- Test mapping resolves `OBX-4` (Test Name) first, then `OBX-3` (Test No.), via `config/test-mappings.json` (`mindray-bs-chem` → fallback `diasys-r910`).

## 3. ASTM E1394-97 Highlights
- `H-12` Processing ID: `PR` (patient result), `QR` (QC), `CR` (calibration), `RQ` (host query), `QA` (query not found `L|1|I`), `SA` (query order reply `O-26=Q`).
- `O-3`: `SampleID^Disk^Cup`; `O-4`: Sample Barcode; `O-16`: Specimen type (`serum`/`urine`/`plasma`).
- `R-3`: `AssayNo^AssayName^Replicate^ResultType(F|I)`; `R-4`: `QuantVal^QualInterp^SI_L^SI_H^SI_I`; `R-5`: Units; `R-6`: `Upper^Lower`; `R-7`: `L`/`H`/`N`.
