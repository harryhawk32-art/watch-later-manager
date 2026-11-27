[日本語](README.ja.md)

# Watch Later Manager

A **Chrome MV3 side-panel extension** for managing YouTube's **Watch Later** playlist—even when it grows to hundreds of videos.

YouTube's native UI only loads a portion of the list at a time and forces you to remove videos one by one. Watch Later Manager calls YouTube's internal **InnerTube API** directly from your browser to fetch the full list, filter videos, bulk delete, and quick-watch—with **no API quota limits** (unlike YouTube Data API v3).

![Watch Later Manager screenshot](docs/screenshot.png)

## Features

- **Full list view**: Automatically fetches all pages of your Watch Later playlist.
- **Filters**: Search by title or channel, and filter by **All / Unwatched / Watched**.
- **Channel filter**: Filter videos by channel with item counts per channel.
- **Bulk delete & Undo**: Select multiple videos (or filter results) to delete in batches, with an Undo option and local audit log.
- **Quick Watch & persistent 3-button controls**: Play videos from the panel with a live progress bar, plus persistent on-page buttons (**Next (Delete)**, **Random (Delete)**, **Skip**) and backup mini controls in the panel.
- **CSV Export / Import**: Back up your list to CSV (all or filtered) or JSON, and re-import video IDs/URLs from CSV.
- **Dark mode**: Automatically follows your system theme (`prefers-color-scheme: dark`).
- **EN / Japanese switch**: Toggle the UI between English and Japanese (`日本語`) from the panel header.

## Install

### Option 1: From GitHub Releases

1. Download `watch-later-manager-<version>.zip` from [GitHub Releases](../../releases) and extract it.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the extracted folder.

### Option 2: From source

1. Clone this repository:
   ```sh
   git clone https://github.com/watch-later-manager/watch-later-manager.git
   ```
2. Open `chrome://extensions` in Chrome, enable **Developer mode**, and click **Load unpacked** on the cloned folder.

## Usage

1. Sign in to YouTube and open your Watch Later page (`https://www.youtube.com/playlist?list=WL`).
2. Click the **Watch Later Manager** icon in the Chrome toolbar to open the side panel.
3. Use the search box, status chips, and channel dropdown to filter your list, select items to delete, or click **Play** / **Random Play** for Quick Watch.
4. During Quick Watch, you can also use the 3 on-page buttons (**Next (Delete)**, **Random (Delete)**, **Skip**) even if the side panel is closed.

When updating the extension, click **Reload** on `chrome://extensions` and reload any open YouTube tabs.

## Language

Click **EN** or **日本語** in the top-right header of the side panel to switch the interface language at any time. The selection is saved in browser storage.

## How it works

- `manifest.json` defines the MV3 extension, permissions, side panel, ES-module service worker, and content scripts.
- `src/shared/` (`i18n.js`, `messages.js`, `playlist.js`, `csv.js`) provides shared localization, message constants, playlist filtering/export helpers, and CSV utilities.
- `src/content/extract.js` runs in the page's `MAIN` world to read `ytcfg` and `ytInitialData` and pass them to the extension.
- `src/content/content.bundle.js` (bundled from `src/content/main.js`, `parser.js`, `innertube.js`, `delete.js`, and `controls.js`) runs as a classic script in the `ISOLATED` world, calling YouTube's InnerTube endpoints (`youtubei/v1/browse` and `youtubei/v1/browse/edit_playlist`) using your active browser session and rendering the on-page controls.
- `src/panel/` (`index.html`, `panel.css`, `index.js`, `actions.js`, `list.js`, `quickwatch.js`, `log.js`, `bridge.js`, `state.js`) powers the Chrome Side Panel UI.
- `src/background/` (`index.js`, `quickwatch.js`, `session.js`, `engine.js`) runs as the Service Worker coordinating the side panel, per-tab Quick Watch state, and on-page button actions.

## Privacy

All data (cached list, settings, language preference, and audit log) stays locally in your browser. Nothing is sent to any external server or analytics service. See [PRIVACY.md](PRIVACY.md) for details.

## Caveats

- This extension uses YouTube's **unofficial internal API**. Changes on YouTube's side may break functionality at any time.
- When fetching fails, the side panel displays the likely cause and (when appropriate) a **Report issue** button to open a pre-filled GitHub issue. No personal information (video IDs, titles, URLs, or emails) is included in the report.
- **Deletion is irreversible.** Always back up your playlist using **Export** or **Export CSV** before performing bulk deletions.
- Not affiliated with, endorsed by, or connected to YouTube or Google. Use at your own risk.

## Development

```sh
npm install       # Install dev dependencies (esbuild, TypeScript, ESLint, Prettier, @types/chrome)
npm run build     # Bundle src/content/main.js into src/content/content.bundle.js
npm run verify    # Bundle freshness check + Prettier check + ESLint + TypeScript check + unit tests
npm test          # Run unit tests only
npm run lint      # Run ESLint
npm run typecheck # TypeScript check (jsconfig.json)
npm run package   # Build dist/watch-later-manager-<version>.zip
```

The `ISOLATED`-world content script is loaded as a bundled classic script (`src/content/content.bundle.js`). After editing any file under `src/content/`, run `npm run build` (staleness is caught by `npm run verify`).

For manual browser verification steps, see [docs/TESTING.md](docs/TESTING.md).

Quality standards: strict TypeScript checking (`jsconfig.json`), ESLint cyclomatic complexity `<= 15` (`<= 20` for `src/content/parser.js`), max 60 non-blank/non-comment lines per function, and `npm run verify` must pass.

## Roadmap

- [ ] Firefox support (WebExtensions API compatibility)
- [ ] Chrome Web Store release (TBD)

## License

[MIT](LICENSE)
