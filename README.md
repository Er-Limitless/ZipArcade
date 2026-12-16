<div align="center">
  <img src="build/icon.png" alt="Zip Arcade Logo" width="120" height="120" />

  <h1>Zip Arcade</h1>

  <p><strong>Download and extract large game archives on Windows without wasting double the disk space.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Platform Windows x64" />
    <img src="https://img.shields.io/badge/Version-2.3.1-2ea44f?style=for-the-badge" alt="Version 2.3.1" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="License MIT" />
  </p>

  <p>
    <a href="../../releases/latest"><strong>⬇️ Download Latest Installer (Windows x64)</strong></a>
  </p>
</div>

---

## 💡 Why Zip Arcade?

Normally, downloading a 50 GB game archive requires **100 GB of free space**—50 GB to save the `.zip` file, plus another 50 GB to extract it.

**Zip Arcade solves this.** It extracts files *while* downloading them directly to your drive, keeping disk usage close to **1× the actual game size** instead of 2×.

---

## ✨ Key Features

- 💾 **Save Half Your Disk Space** — Streams and extracts ZIP and supported RAR files on the fly without saving a duplicate compressed archive on your drive.
- ⚡ **Fast Multi-Worker Downloads** — Splits downloads across up to 32 parallel workers (up to 64 configurable) to maximize your internet speed.
- ⏸️ **Smart Pause & Resume** — Safely pauses and resumes downloads with file integrity checks (CRC32) so completed files aren't lost.
- 🌐 **One-Click Chrome Extension** — Automatically catches download links from your browser and sends them straight to Zip Arcade.
- 🎮 **Built-In Game Library** — Organizes your downloaded games with cover art and metadata from Steam and RAWG.
- 📊 **Live Storage Monitor** — Tracks free space on your chosen download/extraction drive in real time.

<img width="1920" height="1141" alt="Screenshot (23)" src="https://github.com/user-attachments/assets/4e60a3ad-b06f-45f1-a8f2-2e6949585109" />


---

## 📦 Supported Formats

| Format | Download | Auto-Extract | Notes |
| :--- | :---: | :---: | :--- |
| **ZIP** (Store, Deflate, Deflate64, Zstandard, ZIP64) | ✅ | ✅ | Streaming ~1× disk space extraction |
| **RAR** (Single-volume non-solid) | ✅ | ✅ | Extracted via Windows `tar.exe` |
| **RAR** (Single-volume solid / encrypted) | ✅ | ⚠️ | Uses full-download fallback (temporarily needs ~2× space) |
| **Multi-part RAR / 7Z** (`.part1.rar`, `.r00`, `.7z`) | ✅ | ❌ | Downloads cleanly; extract manually with 7-Zip/WinRAR |

*(Note: Password-protected/encrypted ZIP files and split ZIP files are not supported.)*

---

## 🚀 Quick Start

1. **Download the App:** Go to [**Releases**](../../releases/latest) and download `Zip Arcade Setup 2.3.1.exe`.
2. **Install:** Run the installer.  
   > **Note:** Because the installer is currently unsigned, Windows SmartScreen may show an *"Unknown Publisher"* prompt. Click **More info → Run anyway** if you downloaded it directly from this official GitHub release.
3. **Optional — Add Chrome Extension:**
   - Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
   - Click **Load unpacked** and select the `browser-extension` folder from this repository.

---

## 📄 License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.  
Third-party software notices are listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
