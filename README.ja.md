[English](README.md)

# Watch Later Manager

YouTube の「後で見る (Watch Later)」リストが数百件に膨れ上がっても一括で管理できる **Chrome MV3 拡張 (サイドパネル)** です。

YouTube 純正 UI は一覧の一部しか読み込まず、削除も 1 件ずつしか行えません。本拡張は YouTube の**内部 API (InnerTube)** をブラウザ上から直接呼び出し、全件取得・フィルタ・一括削除・クイック視聴を実現します。YouTube Data API v3 と異なり **クォータ制限がありません**。

![Watch Later Manager スクリーンショット](docs/screenshot.png)

## 機能 (Features)

- **全件一覧**: 継続トークンをたどり、Watch Later の全件を取得して表示します。
- **フィルタ**: タイトル・チャンネル名での検索、および **すべて / 未視聴 / 視聴済み** の絞り込みに対応。
- **チャンネル別フィルタ**: チャンネルごとの件数付きでリストを絞り込めます。
- **一括削除と取り消し**: 選択した動画や絞り込み結果を一括削除でき、取り消し (Undo) とローカルの監査ログに対応しています。
- **クイック視聴と常設 3 ボタン**: パネルから動画を再生して進捗バーを確認できるほか、YouTube ページ上の常設 3 ボタン（**次へ(削除) / ランダム(削除) / スキップ**）およびパネル内の予備ボタンで連続視聴・整理ができます。
- **CSV エクスポート / インポート**: 一覧全体またはフィルタ結果を CSV（または JSON）でバックアップし、CSV から動画 ID / URL をインポートできます。
- **ダークモード**: システムのテーマ設定（`prefers-color-scheme: dark`）に自動追従します。
- **EN / 日本語切替**: パネル右上のヘッダーから英語と日本語をいつでも切り替えられます。

## インストール

### 方法 1: GitHub Releases から導入

1. [GitHub Releases](../../releases) から `watch-later-manager-<version>.zip` をダウンロードして展開します。
2. Chrome で `chrome://extensions` を開きます。
3. 右上の **デベロッパー モード** を ON にします。
4. **「パッケージ化されていない拡張機能を読み込む」** をクリックし、展開したフォルダを選択します。

### 方法 2: リポジトリから導入

1. このリポジトリをクローンします:
   ```sh
   git clone https://github.com/watch-later-manager/watch-later-manager.git
   ```
2. Chrome で `chrome://extensions` を開き、**デベロッパー モード** を ON にして、クローンしたフォルダを **「パッケージ化されていない拡張機能を読み込む」** で読み込みます。

## 使い方

1. YouTube にログインし、後で見るページ（`https://www.youtube.com/playlist?list=WL`）を開きます。
2. Chrome ツールバーの **Watch Later Manager** アイコンをクリックしてサイドパネルを開きます。
3. 検索ボックス・ステータスフィルタ・チャンネル別フィルタで動画を絞り込み、一括削除や「再生」「ランダム再生」を実行します。
4. クイック視聴中は、サイドパネルを閉じた状態でもページ上の常設 3 ボタン（**次へ(削除) / ランダム(削除) / スキップ**）で操作できます。

拡張を更新した際は、`chrome://extensions` で拡張の **再読み込み** をクリックし、開いている YouTube タブも再読み込みしてください。

## 言語切替

サイドパネル右上の **EN** / **日本語** ボタンから表示言語を切り替えられます。選択内容はブラウザ内に保存されます。

## 仕組み

- `manifest.json` が MV3 拡張の権限・サイドパネル・ES モジュール版 Service Worker・Content Script の構成を定義します。
- `src/shared/`（`i18n.js` / `messages.js` / `playlist.js` / `csv.js`）が共通の多言語対応・メッセージ定数・プレイリストのフィルタ/エクスポート・CSV 処理を提供します。
- `src/content/extract.js` がページの `MAIN` world で動作し、`ytcfg` や `ytInitialData` を取得して拡張へ渡します。
- `src/content/content.bundle.js`（`src/content/main.js`・`parser.js`・`innertube.js`・`delete.js`・`controls.js` をバンドルした classic script）が `ISOLATED` world で動作し、InnerTube API（`youtubei/v1/browse` / `youtubei/v1/browse/edit_playlist`）を呼び出してページ上の操作ボタンを描画します。
- `src/panel/`（`index.html` / `panel.css` / `index.js` / `actions.js` / `list.js` / `quickwatch.js` / `log.js` / `bridge.js` / `state.js`）が Chrome サイドパネル UI を構成します。
- `src/background/`（`index.js` / `quickwatch.js` / `session.js` / `engine.js`）が Service Worker としてサイドパネル表示、タブごとのクイック視聴状態、ページ上ボタンの操作を管理します。

## プライバシー

キャッシュ・設定・言語設定・監査ログなどのデータはすべてお使いのブラウザ内にのみ保存され、外部サーバーや解析サービスへ送信されることはありません。詳細は [PRIVACY.md](PRIVACY.md) をご覧ください。

## 注意事項

- YouTube の**非公式な内部 API** を使用しているため、YouTube 側の仕様変更により動作しなくなる場合があります。
- 取得に失敗した場合、サイドパネルに想定される原因と（必要に応じて）**問題を報告**ボタンが表示されます。報告用の URL には動画 ID・タイトル・URL・メールアドレスなどの個人情報は含まれません。
- **削除は不可逆です。** 一括削除を行う前に、必ず **エクスポート** または **CSV エクスポート** でバックアップを取得してください。
- 本拡張は YouTube および Google とは無関係であり、自己責任でご利用ください。

## 開発

```sh
npm install       # 開発用ツール (esbuild / TypeScript / ESLint / Prettier / @types/chrome) を導入
npm run build     # src/content/main.js を src/content/content.bundle.js にバンドル
npm run verify    # バンドル鮮度チェック + Prettier チェック + ESLint + TypeScript 型チェック + テスト
npm test          # テストのみ実行
npm run lint      # ESLint のみ実行
npm run typecheck # TypeScript 型チェックのみ実行
npm run package   # dist/watch-later-manager-<version>.zip を作成
```

`ISOLATED` world の content script はバンドル済みの `src/content/content.bundle.js` として読み込まれます。`src/content/` 配下を編集したあとは `npm run build` を実行してください（未更新は `npm run verify` で検出されます）。

実機ブラウザでの手動検証手順は [docs/TESTING.md](docs/TESTING.md) を参照してください。

品質基準: strict 型チェック（`jsconfig.json`）、ESLint 循環的複雑度 15 以下（`src/content/parser.js` は 20 以下）・1 関数 60 行以下（空行・コメント除く）を課し、`npm run verify` の通過を必須としています。

## ロードマップ

- [ ] Firefox 対応（WebExtensions API 互換調整）
- [ ] Chrome Web Store 公開（未定）

## ライセンス

[MIT](LICENSE)
