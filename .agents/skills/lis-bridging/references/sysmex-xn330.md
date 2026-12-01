# Sysmex XN-330 (XN-L Series) — ASTM Interface Reference

## Connection & Setup
- **Protocol:** `XN-L series ASTM` (ASTM E1381 low-level + E1394 high-level).
- **Transport:** TCP/IP (Ethernet, recommended) or RS-232C.
- **Analyzer IPU Menu:** `Setting → Output Setting → Host Computer`
  - Enable `Connect to Host Computer`
  - Select `TCP/IP Connection`, set Bridge PC IP & Port (default example: `5100`)
  - Format: `XN-L series ASTM`

## Record Specifics
- **`O` (Order):**
  - Field 3 (`O.3`) or Field 4 (`O.4`): Specimen/Sample ID (may contain rack/tube/sample components separated by `^`, e.g. `^^SampleID^M` or plain `SampleID`).
  - Field 12 (`O.12`): Action Code — `Q` indicates a Quality Control sample (`isQc = true`).
- **`R` (Result):**
  - Field 3 (`R.3`, Universal Test ID): 5+ components separated by `^`, e.g. `^^^^WBC^1`, `^^^^HGB^1`.
    - Parameter code is in component index 4 (5th component: `WBC`, `RBC`, `HGB`, `HCT`, `MCV`, `MCH`, `MCHC`, `PLT`, `NEUT#`, `LYMPH#`, `MONO#`, `EO#`, `BASO#`, `IG#`, `IG%`, etc.).
  - Field 4 (`R.4`): Value (numeric or qualitative/flag).
  - Field 5 (`R.5`): Unit (e.g. `10*3/uL`, `g/dL`, `%`).
  - Field 7 (`R.7`): Abnormal flag (`N`, `L`, `H`, `LL`, `HH`, `A`, `W`).
  - Field 13 (`R.13`): Completed timestamp `YYYYMMDDHHMMSS`.
- **`C` (Comment):** IP messages / analyzer interpretive flags.

## Known Quirks
- Non-numeric graphic/path records (scattergram/histogram PNG references or action flags like `ACTION_MESSAGE_*`) may appear in `R` records; tag them as `valueType: "flag"` or `"graphic"` instead of numeric results.
- Always filter `isQc: true` before auto-posting to patient LIS endpoints.
