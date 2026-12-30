# TrakGrab

TrakGrab is a native Windows bulk downloader for Traktrain. It searches producers by partial name, scans their complete catalogue, excludes unrelated rows, and saves tracks into organized artist folders.

## Main features

- Partial producer-name search using Traktrain's live search
- Full multi-page profile scan
- Artist slug and user-ID binding to prevent ads from entering a download
- Individual downloads, sticky selection controls, full catalogues, or only tracks missing from Library
- A local Following list with a combined activity feed and quick links to producer profiles
- One queue across batches, with live progress, Retry and Retry all
- Unique temporary files and collision-safe publishing after metadata is written
- Windows-safe filenames, artist subfolders, and skip/rename/overwrite policies
- ID3 title, artist, BPM, source URL, and optional cover art
- Persistent download library and configurable output folder
- Preview player with elapsed time, total duration and a resizable waveform you can click or drag to seek
- Neutral dark, black and paper themes with a custom accent palette, compact rows and reduced motion

## Windows download

Get the portable x64 ZIP from [Releases](https://github.com/uwulean/trakgrabv3/releases/latest). Extract the entire folder and launch `TrakGrab.exe` with `WebView2Loader.dll` alongside it. The unsigned build requires Windows 10 or 11 and the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

## Use

1. Open TrakGrab and search for a producer using a full or partial name.
2. Choose the correct profile from the suggestions.
3. Check tracks to reveal **Download selected** above the list. **Download the rest** queues every track missing from Library across the whole profile. **Download all** includes previously downloaded tracks.
4. Follow progress in **Queue**. A track is only marked **Saved** after its final audio file exists in the selected folder and contains real data.
5. Open completed files from **Library**.

Only save tracks you have permission to use. The default location is `Downloads\TrakGrab`, with one subfolder per producer. Change it in **Preferences**.

## Following and Library

Click **Follow** beside a producer's name. Open **Following** to check their catalogue alongside your other follows. Click a producer to open their page, or use **Refresh** to check for changes. The activity feed shows tracks missing from Library, newest first. Download one, select several, or choose **Download all** to queue the entire feed. If a producer fails to load, the app names them and offers **Download available** for the results it received.

Follows and download history stay on this device. In **Library → Tracks**, check entries and use **Clear selected** to remove just those records. Clearing history leaves files on disk and makes those tracks eligible for the feed and **Download the rest** again. The duplicate policy still applies.

## Desktop controls

- Drag anywhere on the title bar except the three window controls. Double-click to maximize or restore.
- Press **Ctrl+K** to search. **Discover** remembers your last four producers on this device. Use **Clear recent** to remove them.
- Click or drag the waveform or progress line to seek. Use the arrow keys while the seek control has focus.
- Open **Preferences → Appearance** to choose a theme and a preset accent, pick a custom color or enter a six-digit hex value.
- If the app closes during a transfer, reopen **Queue** and choose **Retry** or **Retry all**. Previously completed rows stay intact.
- **Preferences → Parallel downloads** applies across all batches. Lowering the limit lets running jobs finish before starting more.
- For duplicate names, **Skip** keeps the original, **Keep both** adds a numbered suffix and **Replace** explicitly permits overwriting a file.

## Development

Requirements

- Windows 10 or 11
- Node.js 20+
- Rust stable with the MSVC toolchain
- Microsoft Edge WebView2

Commands

```powershell
npm ci
npm run check
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
npm run tauri -- dev
npm run tauri -- build
```

The React frontend lives in `src`. The Rust code in `src-tauri` handles requests, validation, metadata and file operations.
