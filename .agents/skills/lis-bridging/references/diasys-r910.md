# DiaSys respons®910 (v2.2.3.3) — Bidirectional ASTM/ISO Interface Reference

Extracted directly from *DiaSys respons®910 Operator's Manual (v2.2.3.3, pp. 179–196)*.

## Connection & Setup
- **Protocol:** `ASTM/ISO` (ASTM E1381 low-level + ASTM E1394 high-level / ISO 18812:2003).
- **Transport:** TCP/IP (PC can be `Server` or `Client`, default example port `6669`) or RS-232 (`COMx`).
- **Analyzer PC Menu:** `Configuration → Options → L.I.S.`
  - Protocol: `ASTM/ISO`
  - Default Frame Size: `230`, Allow Z Frame: `false`
  - TimeOut for ACK: `15s`, TimeOut for Frame: `15s`
  - `System Automatically Queries Host for Worklist`: `true` (IDEE bidirectional)
  - `System Automatically Sends Results`: `true`
  - `Allow partial analysis`: recommended `true` (if `false`, one unknown test code rejects the entire order with Report Type `X`)
  - Sample Type Codes: `U` (Urine), `S` (Blood/Serum), `P` (Plasma), `C` (CSF)
- **Built-in Debug Tool:** Click Host Interface status icon (top-right) to open **Dataflow Viewer** (`SEND RESULTS`, `IDEE REQUEST`, `Clear Log`).

## Exact ASTM Field Mapping
- **`H` (Header):**
  - `7.1.2`: `|\^&`
  - `7.1.5` Sender: `DiasysTech^R910^<SN>`
  - `7.1.10` Receiver ID: If sent by LIS, must match `Instrument identifier` in R910 BIDIR settings.
  - `7.1.12` Processing ID: `P` (Production) or `D` (Debug — parsed only, not executed).
- **`P` (Patient):**
  - `8.1.4` PID, `8.1.6` `LastName^FirstName^Middle`, `8.1.8` DOB `YYYYMMDD`, `8.1.9` Gender `M`/`F`/`U`.
- **`Q` (Query — R910 → LIS in IDEE mode):**
  - `12.1.3`: `^<SampleID>` (Patient ID empty, component 2 = Sample ID/Barcode).
  - `12.1.13`: `O`.
  - Example: `Q|1|^0042250371||||||||||O`
- **`O` (Order — LIS → R910 response & R910 → LIS result header):**
  - `9.4.3` / `9.4.4`: Specimen ID (Barcode; max 25 chars, max 17 consecutive digits, no `.%`, `.$`, `$%`, cannot start with `{*}` or `{$}`).
  - `9.4.5`: Universal Test ID: **`^^^<CODE>`** (component 4 = 3-char Manufacturer/Host reference code; multiple tests separated by `\`, e.g. `^^^CK\^^^UREAU`).
  - `9.4.6`: Priority `S` (STAT) or `R` (Routine).
  - `9.4.12`: Action Code `C` (Cancel), blank = New/Add.
  - `9.4.16`: Sample Type (`S`/`U`/`P`/`C`).
  - `9.4.26`: Report Type: `O` (Order from LIS), `F` (Final Results), `Q` (Query Response), `P` (Preliminary), `X` (Work Cannot Be Done).
- **`R` (Result — R910 → LIS):**
  - `10.1.3`: `^^^<CODE>` (component 4 = R910 method `Host reference`).
  - `10.1.4`: Value (numeric, qualitative, or `< value` / `> value`).
  - `10.1.5`: Units (empty if qualitative).
  - `10.1.7`: Abnormal Flags: `<` (under range), `>` (over range).
  - `10.1.9`: Result Status: `F` (Final), `V` (Validated manually), `W` (Error), `X` (Cannot be processed), `I` (In analysis), `Q` (Query response).
  - `10.1.11`: Operator UserID.
  - `10.1.13`: Date/Time Completed: **12 chars `YYYYMMDDHHMM`** (no seconds).
- **`C` (Comment):** `11.1.3 = I`, `11.1.4 = Comment/Flags`, `11.1.5 = I`.
- **`L` (Terminator):** `L|1|N`.

## Analytical Flags (pp. 176–178)
Key flags requiring LIS attention: `OK`, `H`, `L`, `TEC-H`, `TEC-L`, `ABSLIM`, `LIN`, `EP`, `P*` (prozone), `CLOT`, `FOAM`, `BUB`, `CARRYOVER`, `QC_CANCEL`, `EDIT`, `RANGH`, `RANGL`.
