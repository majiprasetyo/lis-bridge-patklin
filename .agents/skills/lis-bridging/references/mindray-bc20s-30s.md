# Mindray BC-20s / BC-30s — HL7 v2.3.1 (MLLP) Interface Reference

Extracted directly from *Mindray BC-20S & BC-30S Communication Protocol V1.0 (EN)*.

## Connection & Setup
- **Protocol:** HL7 v2.3.1 over **MLLP** (`<VT>` `0x0B` ... `<FS><CR>` `0x1C 0x0D`), UTF-8 (`MSH-18 = UNICODE`).
- **Transport:** TCP/IP (Ethernet LAN, default example port `5150`). *(Serial 8ID/10ID also exists, but Network HL7 v2.3.1 supports Sample IDs up to 20 chars and bidirectional worklist).*
- **Heartbeat Quirk:** After TCP connection is established, the analyzer sends a single `0x02` byte every 3 seconds as a heartbeat. The MLLP listener must silently ignore standalone `0x02` bytes so `raw_logs` is not flooded.

## Message Types
1. **`ORU^R01` → `ACK^R01` (Sample & QC Results):**
   - **Sample Result:** `MSH-11 = P`, `OBR-4 = 00001^Automated Count^99MRC`, Sample ID in `OBR-3`.
   - **QC Result:** `MSH-11 = Q`, `OBR-4 = 00003^LJ QCR^99MRC`, QC File No. in `OBR-3`, Lot No. in `PID-3`.
   - **ACK Requirement:** `ACK^R01` MUST mirror incoming `MSH-10` into `MSA-2`, mirror incoming `MSH-11` (`P` or `Q`) into `MSH-11`, set `MSH-12 = 2.3.1`, `MSH-18 = UNICODE`.
2. **`ORM^O01` → `ORR^O02` (Bidirectional Worklist Query):**
   - Analyzer sends `ORM^O01` with `ORC|RF||<SampleID>||IP` (Sample ID in `ORC-3`).
   - Bridge replies `ORR^O02` with `MSA|AA|<MSH-10>`, `PID`, `PV1`, `ORC|AF|<SampleID>`, `OBR|1|<SampleID>||00001^Automated Count^99MRC|...|HM`, and `OBX` (`08002^Blood Mode^99MRC`, `08003^Test Mode^99MRC`).
   - **Critical rule (p. 24):** `ORC-2` and `OBR-2` MUST both equal the queried `<SampleID>`.

## OBX-3 Parameter Coding & Unit Conversions (Labkes PWK)
- `6690-2^WBC^LN` (`10*9/L` or `10*3/uL`) → `LEU` (`/mm3`, `× 1000` if `10*9/L` or `10*3/uL`)
- `789-8^RBC^LN` (`10*12/L`) → `ERI` (`juta/mm3`)
- `718-7^HGB^LN` (`g/L` or `g/dL`) → `HB` (`g/dL`, `× 0.1` ONLY if unit is exact `g/L`)
- `4544-3^HCT^LN` (`%`) → `HT` (`%`)
- `777-3^PLT^LN` (`10*9/L` or `10*3/uL`) → `TROM` (`/mm3`, `× 1000` if `10*9/L` or `10*3/uL`)
- `787-2^MCV^LN` (`fL`) → `MCV`
- `785-6^MCH^LN` (`pg`) → `MCH`
- `786-4^MCHC^LN` (`g/L` or `g/dL`) → `MCHC` (`g/dL`, `× 0.1` ONLY if unit is exact `g/L`)
- `736-9^LYM%^LN` (`%`) → `DIFF-LIM`
- `10029^MID%^99MRC` (`%`) → `MID%` (3-part diff mid-cells)
- `10030^GRAN%^99MRC` (`%`) → `GRAN%` (3-part diff granulocytes; optional alias `DIFF-NEU`)

## Filtering Rules
- **Abnormal Flags (`OBX-8`):** May combine flags with `~`, e.g. `H~N`, `L~N`, `H~A`, `L~A`. Extract `H`/`L`/`A`/`N` cleanly.
- **Skip non-clinical OBX rows:** `OBX-2 = ED` (Base64 histograms `15000`/`15050`/`15100`), histogram metadata (`15001`–`15204`), and mode/header OBX (`08001`–`08003`, `30525-0`, `01002`, `05001`, `01006`).
- **Capture morphology flags (`OBX-2 = IS` with value `T`):** codes `12002`–`12018`, `34165-1`, `15192-8`, `15198-5`, `15199-3` → append description to `comments`.
