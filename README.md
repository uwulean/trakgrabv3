# TrakGrab v3

TrakGrab is a native Windows bulk downloader for Traktrain. It searches producers by partial name, scans their complete catalogue, excludes unrelated rows, and saves tracks into organized artist folders.

## Main features

- Partial producer-name search using Traktrain's live search
- Full multi-page profile scan
- Artist slug and user-ID binding to prevent ads from entering a download
- One-click full-catalogue download plus individual and multi-select downloads
- Concurrent queue with live progress and per-track retry
- Atomic `.part` writes followed by an on-disk file verification
- Windows-safe filenames, artist subfolders, and skip/rename/overwrite policies
- ID3 title, artist, BPM, source URL, and optional cover art
- Persistent download library and configurable output folder
- In-app audio player
- Frameless custom title bar, custom cursor, dark/light themes, accent choices, and reduced-motion option

## Use

1. Open TrakGrab and search for a producer using a full or partial name.
2. Choose the correct profile from the suggestions.
3. Select **Download all** to save the complete catalogue, or choose individual tracks.
4. Follow progress in **Queue**. A track is only marked **Saved** after its final audio file exists in the selected folder and contains real data.
5. Open completed files from **Library**.

The default location is `Downloads\TrakGrab`, with one subfolder per producer. Change it in **Preferences**.

## Development

Requirements:

- Windows 10 or 11
- Node.js 20+
- Rust stable with the MSVC toolchain
- Microsoft Edge WebView2

Commands:

```powershell
npm install
npm run check
npm run tauri -- dev
npm run tauri -- build
```

Frontend code lives in `src`; the Rust network, validation, metadata, and file engine lives in `src-tauri`.
