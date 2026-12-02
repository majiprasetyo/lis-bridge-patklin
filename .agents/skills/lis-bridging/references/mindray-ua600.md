# Mindray UA-600 / UA-600T — RS-232 Raw ASCII Stream Reference

Verified directly from **Chapter 9 (Serial Communication Specification)** of the official Mindray UA-600 / UA-600T Operator's Manual.

## 9.1 Cable Connection (Figure 9.1 — Null-Modem Crossed)
- **Analyzer side:** DB9 Male
- **Computer / Converter side:** DB9 Female
- **Pinout (Crossed TXD/RXD):**
  - Analyzer Pin `2` ↔ Computer Pin `3`
  - Analyzer Pin `3` ↔ Computer Pin `2`
  - Analyzer Pin `5` (GND) ↔ Computer Pin `5` (GND)

## 9.2 Basic Specifications (Table 9.1)
- **Mode:** Asynchronous serial communication (unidirectional — analyzer sends, computer receives without replying)
- **Signals:** `TXD`, `RXD`, `GND`
- **Baud rate:** `9600`, `19200`, `38400`, or `57600` bps (must match analyzer menu!)
- **Data length:** `8` bits
- **Parity:** **`Odd`** (**CRITICAL: `8-O-1`**, NOT `8-N-1`!)
- **Stop bit:** `1` bit
- **Transport in LIS Bridge:**
  - Direct **RS-232C (COM port)** via USB-to-RS232 FTDI cable + Null-Modem DB9 Female-to-Female (`npm install serialport`), OR
  - **TCP/IP** via RS232-to-TCP hardware converter (e.g. USR-TCP232 set to **`8-O-1` Odd parity**, default port `5300`).

## 9.3 Transmission Content (Table 9.2)
- One frame = one urine report, **NO `STX`/`ETX` wrapper**.
- Lines end with `CRLF` (`0x0D 0x0A`); **the frame ends with a blank line (`0x0D 0x0A`)**.
- Fields inside test lines are separated by **TAB (`0x09`)**.
- Symbol substitutions:
  - `±` → **`+-`** (trace)
  - `µ` → **`u`** (e.g. `umol/L`, `Leu/uL`)

| Line | Field 1 | Field 2 (after `0x09` TAB) | Description |
| :--- | :--- | :--- | :--- |
| 1 | `20XX-XX-XX` | *(empty)* | Date (only one field) |
| 2 | `XX:XX:XX` | *(empty)* | Time (only one field) |
| 3 | `XXX` | *(empty)* | Sample ID (only one field) |
| 4 | *(blank)* | | Blank separator line |
| 5–14 | `<Test Item 1..10>` | `<Result 1..10>` | 10-parameter strip rows |
| 15 | `<Test Item 11>` | `<Result 11>` | 11th parameter (blank if 10-item strip) |
| End | *(blank `0x0D 0x0A`)* | | End of frame |

## 11 Standard Urine Strip Parameters (U-11)
| Code | Aliases Handled | Base44 `lisCode` | Typical Values |
| :--- | :--- | :--- | :--- |
| `UBG` | `URO` | `U-URO` | `Normal`, `3.2 umol/L`, `1+`..`3+` |
| `BIL` | | `U-BIL` | `Neg`, `1+`, `2+`, `3+` |
| `KET` | | `U-KET` | `Neg`, `+-`, `1+`, `2+`, `3+` |
| `BLD` | `BLO`, `ERY` | `U-BLD` | `Neg`, `+-`, `1+`, `2+`, `3+` |
| `PRO` | | `U-PROT` | `Neg`, `+-`, `1+`, `2+`, `3+`, `30 mg/dL` |
| `NIT` | | `U-NIT` | `Neg`, `Pos` |
| `LEU` | `WBC` | `U-LEU` | `Neg`, `+-`, `1+`, `2+`, `3+` |
| `GLU` | | `U-GLU` | `Neg`, `+-`, `1+`, `2+`, `3+`, `4+` |
| `SG` | | `U-BJ` | `1.005` – `1.030` |
| `pH` | | `U-PH` | `5.0` – `9.0` |
| `VC` | `ASC` | `VC` | `Neg`, `1+`, `2+` |
