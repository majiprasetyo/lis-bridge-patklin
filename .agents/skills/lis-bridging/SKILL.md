---
name: lis-bridging
description: >-
  Use this skill when building, modifying, debugging, or adding clinical laboratory
  instrument drivers, protocol parsers (ASTM E1381/E1394, HL7 v2.6 MLLP, RS-232 Raw ASCII),
  test code mappings, or LIS HTTP forwarding in the lis-bridge-patklin project.
---

# Clinical Laboratory Instrument Bridging Skill (Patklin → LIS)

This skill defines the architecture, safety rules, and vendor protocol quirks for bridging clinical laboratory analyzers to the LIS.

## Core Architecture Rules

Always preserve the 4-layer separation:
1. **Transport & Framing Engine (`src/engines/`)**
   - `astm.ts`: ASTM E1381 low-level handshake (`ENQ`/`ACK`/`NAK`/`EOT`, `STX`/`ETX`/`ETB`, modulo-256 hex checksum, frame reassembly, TCP Server & Client).
   - `hl7-mllp.ts`: HL7 v2 MLLP framing (`0x0B` ... `0x1C 0x0D`), segment parsing, mandatory `ACK` (`MSA|AA` / `MSA|AE`).
   - `ascii-stream.ts`: Unidirectional ASCII stream (`STX` ... `ETX` or idle-timeout block) over RS-232 serial (`serialport`) or RS232-to-TCP converter.
2. **Instrument Driver (`src/drivers/`)**
   - One file per analyzer model. Parses protocol records into the unified `NormalizedLabMessage` schema (`src/types.ts`).
   - Never hardcode LIS URLs or SQLite queries inside a driver.
3. **Persistence & Audit (`src/db/store.ts`)**
   - **Mandatory raw logging:** Always persist raw incoming/outgoing frames to `raw_logs` *before* parsing so failed messages can be inspected and replayed.
   - **Outbox queue:** Never drop results if the LIS API is unreachable. Enqueue into `outbox_queue` with automatic retry.
4. **LIS Forwarder (`src/lis/forwarder.ts`)**
   - Applies test-code mapping (`config/test-mappings.json`) before HTTP `POST` to LIS.
   - Handles bidirectional Host Query lookups (e.g. DiaSys respons®910 IDEE mode) via LIS Order API or local `pending_orders` table.

## Clinical Data Safety Rules

- **QC Separation:** Always detect and tag Quality Control (`isQc: true`) samples (e.g. Action Code `Q` in ASTM `O` record) so QC runs are never written to patient clinical records.
- **No Silent Drops:** Unmapped parameter codes must still be logged and either forwarded with raw code or flagged (`unmapped: true`), never silently discarded without trace.
- **Preserve Flags & Units:** Always carry analytical/abnormal flags (`H`, `L`, `<`, `>`, `CLOT`, `ABSLIM`, etc.) and units alongside values.
- **PHI Hygiene:** Never commit `data/*.db`, `logs/`, or real patient captures to Git.

## Supported Instrument References

Read the relevant reference file before changing any instrument driver:
- **Sysmex XN-330 (Hematology, ASTM):** [sysmex-xn330.md](./references/sysmex-xn330.md)
- **DiaSys respons®910 (Clinical Chemistry, Bidirectional ASTM/ISO):** [diasys-r910.md](./references/diasys-r910.md)
- **SD Biosensor STANDARD F200 (Immunoassay/FIA, HL7 v2.6 MLLP):** [sdbiosensor-f200.md](./references/sdbiosensor-f200.md)
- **Mindray UA-600 / UA-600T (Urinalysis, RS-232 Raw ASCII):** [mindray-ua600.md](./references/mindray-ua600.md)
- **Mindray BC-20s / BC-30s (3-Part Hematology, Bidirectional HL7 v2.3.1 MLLP):** [mindray-bc20s-30s.md](./references/mindray-bc20s-30s.md)
- **Target LIS (Base44 — LIS Lab Klinik Labkes PWK):** [base44-lis-labkes-pwk.md](./references/base44-lis-labkes-pwk.md)

## Adding a New Analyzer Checklist

1. Create `references/<vendor>-<model>.md` documenting transport, protocol, sample raw frames, and quirks.
2. Add a driver in `src/drivers/<vendor>-<model>.ts` returning `NormalizedLabMessage`.
3. Register the driver in `src/index.ts` and add an entry to `config/instruments.example.json` + `config/test-mappings.example.json`.
4. Add a simulator in `simulators/sim-<vendor>-<model>.ts` and an end-to-end test in `tests/e2e.test.ts`.
5. Run `npm test` (using `node --test tests/e2e.test.ts`) and verify all tests pass.
