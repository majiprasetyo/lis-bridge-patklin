# SD Biosensor STANDARD F200 — HL7 v2.6 (IHE PCD-01) Reference

## Connection & Setup
- **Protocol:** HL7 v2.6 — IHE PCD-01 (Device Observation Reporter) over **MLLP**.
- **Transport:** TCP/IP (F200 acts as TCP Client connecting to Bridge PC TCP Server, default example port `5200`).
- **Framing (MLLP):**
  - Start byte: `<VT>` (`0x0B`)
  - End bytes: `<FS><CR>` (`0x1C 0x0D`)
  - Segment separator: `<CR>` (`0x0D`)

## Workflow
1. F200 opens a TCP connection to Bridge Server and sends `ORU^R01`.
2. Bridge parses message, saves raw log, enqueues normalized result, and immediately replies with HL7 `ACK` (`MSA|AA|<MSH-10>`).
3. F200 receives `ACK` and closes the socket (short-lived connection per result).

## Key Segments
- **`MSH`**: Field 10 (`MSH-10`) is Message Control ID — **must** be echoed in `MSA-2` of `ACK`.
- **`PID`**: Patient ID (`PID-3`), Patient Name (`PID-5`).
- **`OBR`**: Filler/Placer Sample ID (`OBR-2` / `OBR-3`), Universal Service ID (`OBR-4`), Observation Date/Time (`OBR-7`).
- **`OBX`**:
  - `OBX-2`: Value Type (`NM` numeric, `ST`/`CWE` qualitative).
  - `OBX-3`: Observation Identifier (`Code^Name`).
  - `OBX-5`: Observation Value (quantitative number or qualitative `Positive`/`Negative` + COI).
  - `OBX-6`: Units.
  - `OBX-7`: Reference Range.
  - `OBX-8`: Abnormal Flags (`N`, `H`, `L`, `A`, `POS`, `NEG`).
  - `OBX-11`: Observation Result Status (`F`, `C`, `P`).
- **`NTE`**: Device metadata such as `SerialNo`, `LotNo`, cartridge expiry, or operator notes.
