# Zip Arcade (v2.3.1)

![Zip Arcade Logo](public/icon.svg)

**Zip Arcade** is a Windows desktop download manager, streaming archive extractor, and local game library built with Electron, React, TypeScript, and SQLite. It is engineered around a **Strict ~1.0x Disk Space** streaming design—downloading and extracting game archives directly to their final folder without saving a duplicate full copy of the `.zip` archive on disk.

---

## Features

### 1. Streaming Extraction (~1.0x Disk Architecture)
- **Independent ZIP & ZIP64 Engine:** Powered by `@zip.js/zip.js` and `fzstd`, Zip Arcade probes remote archives via HTTP `Range`, reads only the Central Directory and entry headers, and extracts files directly through temporary `.zippart-*` staging with atomic promotion—avoiding full archive duplication.
- **Supported Compression Methods:** Store (`0`), Deflate (`8`), Deflate64 (`9`), and Zstandard (`93`).
- **Simultaneous RAR Extraction:** Streams single-volume non-solid `RAR4`/`RAR5` archives on Windows via built-in `tar.exe`; single-volume solid/encrypted RARs fall back to full archive download followed by `tar.exe` unpack, while multi-volume parts (`.partN.rar` / `.rNN`) download directly without auto-extraction.
- **Integrity & Security Guards:**
  - Enforces full uncompressed size and CRC32 checksum verification on every ZIP entry before promoting to destination.
  - Protects against ZIP path traversal (`..`, Windows drive letters, UNC paths, NUL/control characters, Windows reserved names), symlinks, and ZIP bombs (entry count, declared size, compression ratio, and runtime byte limits).

### 2. Multi-Worker Downloading, Bounded RAM & Pause/Resume
- **Selectable Worker Concurrency:** Downloads and Settings let you select `4x`, `8x`, `16x`, `24x`, or `32x` stream workers (Home Quick Analyze exposes `1x`, `2x`, `4x`, `8x`, `16x`; capped at `32` per job), plus `1`–`5` simultaneous downloads in Settings. For `.zip` / `ZIP64` jobs, workers drive intra-entry parallel HTTP `206 Range` chunk fetching (activated automatically on entries `>= 2 MiB`) under a shared worker semaphore and strictly bounded RAM lookahead window (`16 MiB` per entry / `32 MiB` global default).
- **Resilient Pause, Resume & Crash Recovery:**
  - **Completed entries:** Verified files already promoted to disk are checkpointed (`.zadl_zip_state_<id>.json`) and never re-downloaded or re-extracted on resume.
  - **Store (`method 0`) entries:** Preserve verified partial `.zippart-*` bytes across pause, interruption, and app restarts; on resume, prefix CRC32 is re-verified before requesting missing bytes via exact `Range` offsets.
  - **Compressed entries (`8`, `9`, `93`):** Discard incomplete `.zippart-*` files on pause/interruption to maintain ~1.0x disk usage and restart cleanly from entry byte `0` on resume.
  - Validates `ETag`, `Last-Modified`, HTTP `206`, and `Content-Range` on every chunk; falls back cleanly to sequential `ZipReaderStream` if a server returns `HTTP 200` instead of `206`.
- **Network Watchdog & Auto-Resume:** Detects network stalls and drops cleanly without freezing UI speeds, surfacing interruption alerts with one-click Force Resume or configurable Auto-Resume.

### 3. Transparent Separated Progress UI
- **Verified Progress (solid bar + primary %):** Tracks only size-verified and CRC32-verified files promoted to disk; stays monotonic across pauses, restarts, and retries without inflating completion with unverified active bytes.
- **Active Progress (lighter overlay bar + `Active: X in progress`):** Visualizes volatile work in progress on unfinished entries (including Store partial files and bounded RAM lookahead buffers) separately from verified work.
- **Rolling Network Speed & Honest ETA:** Measures speed over a rolling 4-second window strictly from HTTP wire bytes received (never from decompressed payload size) and calculates ETA from remaining compressed wire bytes when reliably measurable (`ETA —` otherwise).

### 4. Unified Auto Capture & Browser Extension
- **Companion Extension (`browser-extension/`):** Intercepts supported direct archive downloads in Chromium browsers and routes them to Zip Arcade via `BrowserBridge` (`http://127.0.0.1:48124`). When Zip Arcade is closed, launches the desktop app via the `ziparcade://` protocol.
- **Synchronized Auto Capture Toggle:** Toggling **Auto Capture ON/OFF** stays synchronized across the Chrome extension popup, `BrowserBridge`, desktop `ClipboardMonitor`, and SQLite settings. Manual URL pasting and in-app downloads remain available even when Auto Capture is OFF.

### 5. Game Metadata & Local Library ("My Games")
- Resolves game titles, artwork, descriptions, and trailers via Steam Store metadata and an optional user-supplied RAWG API key in Settings.
- Tracks installed library entries, lets you assign executables, and verifies on-disk folders.

---

## Supported Archive Formats

| Format | Extraction Behavior | Pause / Resume Behavior |
|---|---|---|
| `.zip` / `ZIP64` — Store (`0`) | Streaming HTTP `206 Range` (parallel `>= 2 MiB`) + `200 OK` fallback | Resumes completed files + verified Store partial offsets (Range) |
| `.zip` / `ZIP64` — Deflate (`8`), Deflate64 (`9`), Zstd (`93`) | Streaming HTTP `206 Range` (parallel `>= 2 MiB`) + `200 OK` fallback | Resumes completed files; restarts unfinished compressed entry cleanly |
| `.rar` (`RAR4` / `RAR5`) | Simultaneous batch unpack via Windows `tar.exe` (single-volume non-solid); full-download + `tar.exe` fallback for single-volume solid; multi-volume (`.partN.rar`/`.rNN`) downloaded only | Streaming resumes completed batches via `.zadl_rar_state.json` + HTTP `Range`; solid/multi-part resume partial download via `Range` (`HTTP 200` restarts from `0`) |
| Direct files (`.exe`, `.bin`, `.iso`, `.7z`, etc.) | Direct HTTP/HTTPS download (saved directly; not auto-extracted) | HTTP `Range` resume supported (`HTTP 200` restarts from `0`) |
| `.acpkg`, encrypted ZIPs, split ZIPs, LZMA/BZip2 ZIPs | **Not supported** | Rejected cleanly with explicit error messages |

---

## Installation & Usage (End Users)

1. Download **`Zip Arcade Setup 2.3.1.exe`** from GitHub Releases.
2. Run the Windows x64 installer (choose install folder and shortcuts as desired).
   > **Note:** The current installer is **unsigned**, so Windows Defender SmartScreen may show an "Unknown publisher" warning. **Only** click **More info → Run anyway** when you trust the installer source and downloaded it from an official release you recognize.
3. Launch **Zip Arcade**, paste a direct archive link (or use the Chrome extension), pick a destination folder and worker count (`4x`–`32x`), and click **Start**.

### Chrome / Edge / Brave Extension Setup
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the **`browser-extension`** folder (included in the repository and in the installed app's `resources/browser-extension/` directory).
4. Open the extension popup to confirm the bridge shows connected (`127.0.0.1:48124`) and configure **Auto Capture** or site filters.

---

## System Requirements

- **Runtime (End Users):** Windows 10 or Windows 11 (64-bit / x64).
- **Development & Packaging:** Windows 10 or Windows 11 (x64), [Node.js 18+](https://nodejs.org/) (tested with Node.js 20.16), `npm`.

---

## Known Limitations

- **Unsigned Binaries:** `Zip Arcade Setup 2.3.1.exe` and `Zip Arcade.exe` are currently unsigned (`NotSigned`), which can trigger Windows SmartScreen warnings.
- **Compressed Entry Resume Granularity:** Unfinished compressed ZIP entries (`Deflate`, `Deflate64`, `Zstandard 93`) do not checkpoint mid-stream decoder state in order to preserve Strict ~1.0x disk usage; pausing or losing connection restarts only the unfinished compressed entry from byte `0` while keeping completed files untouched.
- **Single-File Compressed Archives:** When an archive contains only one large compressed file, solid verified progress stays at `0%` (with live `Active` overlay progress advancing) until final CRC32 verification succeeds.
- **Full-Download Fallbacks (~2x Temporary Disk):** While `.zip` / `ZIP64` streaming maintains Strict ~1.0x disk usage, single-volume solid `.rar` archives fall back to downloading the full `.rar` file before `tar.exe` unpacks it (temporarily using up to ~2x space until extraction succeeds and the archive is removed, unless **Keep Archive** is enabled or extraction fails).
- **Servers Without HTTP Range (`200 OK` Fallback):** ZIP downloads from servers that ignore `Range` headers (or return `HTTP 200` mid-transfer) fall back to single-stream sequential `ZipReaderStream` extraction and restart from byte `0` on pause/resume; direct HTTP/`.rar`/`.7z` downloads also restart from byte `0` if a server returns `HTTP 200` on resume.
- **Unavailable ETA:** When total archive/payload byte length is omitted or speed is `0`, ETA displays `ETA —`.
- **Platform Target:** Packaged and verified on Windows x64.

---

## Development Setup & Building from Source

```bash
# 1. Install dependencies
npm install

# 2. Run in development mode (Vite + Electron)
npm run dev

# 3. Type-check renderer & Electron TypeScript
npx tsc --noEmit
npx tsc -p tsconfig.electron.json --noEmit

# 4. Run full automated Jest suite
npm test -- --verbose

# 5. Build production bundles (dist/ and dist-electron/)
npm run build

# 6. Package Windows x64 NSIS installer into release/
npm run dist
```

User data, SQLite history (`ziparcade.db` + `-wal`/`-shm`), settings, and library records are stored per-user under `%APPDATA%\Zip Arcade\` (with automatic non-destructive migration from legacy `nightfall.db` if present).

---

## Third-Party Licensing

Full third-party copyright notices and license texts bundled with Zip Arcade are provided in [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt), including:
- `@zip.js/zip.js` (`2.27.0`) — BSD-3-Clause
- `fzstd` (`0.1.1`) — MIT
- `better-sqlite3`, `electron-updater`, `hls.js`, `immer`, `node-fetch`, `react`, `react-dom`, `zustand`, `framer-motion`, `lucide-react` — MIT / ISC / Apache-2.0 notices as documented in [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt).

*(Notice: A standalone repository `LICENSE` file should be selected and added explicitly by the repository owner before publishing open-source licensing terms.)*
