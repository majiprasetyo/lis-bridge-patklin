# Mindray UA-600 / UA-600T — RS-232 Raw ASCII Stream Reference

## Connection & Setup
- **Protocol:** Unidirectional Raw ASCII Text Stream (print-block format framed by `STX` `0x02` ... `ETX` `0x03`, or newline-delimited block with idle timeout fallback).
- **Transport:**
  - Direct **RS-232C (COM port)** via USB-to-RS232 cable (requires `npm install serialport`), OR
  - **TCP/IP** via an RS232-to-TCP hardware converter (e.g. Moxa / USR-TCP232, default example port `5300`).
- **Typical Serial Settings:** `9600` or `19200` baud, `8N1` (8 data bits, No parity, 1 stop bit), No flow control. Always verify on analyzer setup menu.

## 11 Standard Urine Strip Parameters (U-11)
| Code | Parameter | Typical Values |
| :--- | :--- | :--- |
| `UBG` | Urobilinogen | `Normal`, `1+`, `2+`, `3+`, `3.2 umol/L` |
| `BIL` | Bilirubin | `Neg`, `1+`, `2+`, `3+` |
| `KET` | Ketone | `Neg`, `+-`, `1+`, `2+`, `3+` |
| `BLD` | Blood / Erythrocytes | `Neg`, `Trace`, `1+`, `2+`, `3+` |
| `PRO` | Protein | `Neg`, `Trace`, `1+`, `2+`, `3+`, `30 mg/dL` |
| `NIT` | Nitrite | `Neg`, `Pos` |
| `LEU` | Leukocytes | `Neg`, `Trace`, `1+`, `2+`, `3+` |
| `GLU` | Glucose | `Neg`, `1+`, `2+`, `3+`, `4+` |
| `SG` | Specific Gravity | `1.005` – `1.030` |
| `pH` | pH | `5.0` – `9.0` |
| `VC` / `ASC` | Ascorbic Acid | `Neg`, `1+`, `2+` |

## Field Calibration Note
Because Mindray UA-600/600T firmware variants differ slightly in spacing/markers (e.g. `*` prefix for abnormal values, `NO.` vs `ID:` for sample ID):
1. Always capture 1–2 live test strips first and inspect the `raw_logs` view in the Web Dashboard.
2. Adjust regex patterns in `src/drivers/mindray-ua600.ts` if the local unit's firmware uses custom labels.
