# SD Biosensor STANDARD F-Line (F200 / F2400) — IHE PCD-01 HL7 Reference

Source: **IHE PCD-01 DEC (HL7) Communication Guidance 1.3.0** (`SDT-FLINE-COMMUNICATION-GUIDANCE-1.0`, SD Biosensor Instrument R&D Dept.).
Applies to **STANDARD F200** and **STANDARD F2400** (TCP/IP only; UART not supported).

## 1. TCP/IP Transport & Graceful Close (CRITICAL)
- Analyzer acts as **TCP Client**, LIS Bridge acts as **TCP Server** (default port **TCP `5200`**).
- Framing: HL7 MLLP (`0x0B` ... `0x1C 0x0D`), segments separated by `0x0D` (`<CR>`), UTF-8 (`UNICODE UTF-8`).
- **Half-Open Graceful Close:** Immediately after sending `ORU^R01^ORU_R01`, the analyzer calls `shutdown(s, SD_SEND)` (client sends TCP FIN) and waits in `recv()` until the LIS server sends `ACK^R01^ACK` and closes its write side (`FIN`).
  - Therefore `Hl7MllpEngine` MUST run with `gracefulCloseAfterAck: true` (`allowHalfOpen: true` on `net.createServer`, then `socket.end()` after writing ACK).

## 2. Acknowledgement Format (HL7 v2.6 Enhanced Mode)
- Incoming `MSH-15 = AL`, `MSH-16 = NE`.
- Reply MUST be `ACK^R01^ACK` with **`MSA|CA|<MSH-10>`** (`CA` = Commit Accept, echoing `MSH-10` including braces `{...}` if present).

## 3. Observation & QC Parsing Rules
| Item | Wire Detail | Handling |
|---|---|---|
| Sample / Patient ID | `OBR-2`/`OBR-3` hold analyzer-generated UUIDs (`...^GUID`); user-typed ID is in `PID-3` | Prefer `PID-3` whenever `OBR-3` is a GUID |
| `PID-5` Name | `^^^^^^U` (`U` = HL7 NameTypeCode) | Use components 0..5 only (`^^^^^^U` → blank, NOT `"U"`) |
| Quantitative (`OBX-2 = NM`) | `OBX-5` number, `OBX-6` unit (`%^Percent^NGSP`), `OBX-7` range (`[4.0;15.0]`) | LOINC-based `OBX-3` lookup (e.g. `55454-3` HbA1c, `14957-5` Microalbumin) |
| Qualitative (`OBX-2` empty) | `OBX-5` empty; `OBX-8 = A` (Positive) or `N` (Negative) | Derive `"Positive"` / `"Negative"` from `OBX-8` |
| Coded (`OBX-2 = CWE`) | `OBX-5 = LA19017-5^Influenza A virus positive^LN` | Extract component 1 display text & infer flag |
| Result Status (`OBX-11`) | `F` = Valid, `X` = Invalid | Flag `X` as `Invalid` |
| Quality Control (QC) | Often omits `PID`; `OBX-3 = QC-<n>^...^SDB` or `*-255`; `OBX-8 = QC`/`Pass`/`Fail` | Mark `isQc = true` (skip from patient LIS forwarding) |
| `NTE` Metadata | `Device Information,Date of manufacture=...,LotNo=...,SerialNo=...,Kind=...` and `Cut Off Index,Value=...` | Extract into `deviceMetadata` |

## 4. Network Settings on the Analyzer
- **STANDARD F200:** `Main menu → Supervisor → Settings → General Settings`
  - **Network:** IP Address (e.g. `192.168.10.50`) & Gateway
  - **LIS Parameters:** Server IP **`192.168.10.10`**, Port **`5200`**, **Auto Send = ON**, **Resend Function = ON** (safe because LIS Bridge sends `MSA|CA` ACK!)
- **STANDARD F2400:** `MainMenu → Utility → Network`
  - **Network:** IP Address, Subnet Mask (`255.255.255.0`), Gateway
  - **HIS/LIS:** Server IP **`192.168.10.10`**, Port **`5200`**
