# WLM Night Audit — 2026-12-15

Baseline: `npm run verify` 成功 / 103 tests pass（着手前確認済み）。
境界: 実Chrome起動禁止、テスト条件の緩和禁止、既存ファイル削除・移動禁止、commit/push/公開禁止。
Plan照合（handoff境界）: 本書の §3 の各件は目的 (1) の一覧に含まれるものだけを編集対象とし、
(2) 失敗する再現テスト→最小修正、(3) 全件に disposition、(4) verify 3回までを範囲とする。
Jev は本セッションで利用不可のため、この計画照合をその代替として記録する。

## 1. src 24 JSファイル ↔ テスト対応表

凡例: ◎=主要分岐テスト済 / △=一部のみ / ×=直接テストなし

| #   | ファイル                        | テスト                                                                                 | 未テストの主な分岐                                                                                                                                                                   |
| --- | ------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `src/shared/i18n.js`            | ◎ `i18n.test`（辞書parity・プレースホルダ・t()・_locales）                             | `onLangChange` 購読解除/例外隔離、`setLang` 永続化・不正値正規化、`initLang` 保存値読込、`applyI18n` DOM適用（placeholderはinputのみ）                                               |
| 2   | `src/shared/types.js`           | —                                                                                      | ランタイム無し（`export {}` のみ）。型以外の対象なし                                                                                                                                 |
| 3   | `src/shared/diagnostics.js`     | ◎ `diagnostics.test`（classify全コード、redact、URL上限）                              | `sanitizeDetail(null)`、`classifyFailure` UNKNOWN落下、`buildIssueUrl` の code 自体が異常に長いケース（呼び出し側は列挙型のみ）                                                      |
| 4   | `src/shared/playlist.js`        | ◎ `parser.test`+`csv.test`（filter全種・stats・parseLenSec基本・buildExportPayload）   | `clampInt` 境界、`safeText`/`pickTitle` 形状（parser経由で間接）、`filterEntries` で長さ不明エントリの除外、カスタム `autoDelPercent`                                                |
| 5   | `src/shared/csv.js`             | ◎ `csv.test`（escape・serialize往復・import基本・aggregate）                           | 下記 B-2/B-3/B-12、B-13（ヘッダ不備、空行、非配列入力）                                                                                                                              |
| 6   | `src/shared/messages.js`        | △ 定数は全体で使用。`sendToTab`/`sendRuntime` の不可用時ガードは未テスト               | chrome 不在時の throw（T-1で追加）                                                                                                                                                   |
| 7   | `src/content/parser.js`         | ◎ `parser.test`+`parser-lockup-2026.test`                                              | `readInitialDataFromDom`、`findFirstObject` 循環、`percentFromOverlays` の WATCHED/clamp、`extractPlaylistMetadata` 件数抽出、lockup の `metadataParts` 位置依存（実データ形状依存） |
| 8   | `src/content/innertube.js`      | ◎ `content-innertube-delete.test`+`parser.test`（fetchAll継続・retry・auth・headers）  | `getClientContext`、`getSessionIndex` 空値、`buildPlaylistBrowseBody` params有無、`editPlaylist` 非成功status、`ensurePlaylistOrder` 枯渇、cookie decode（B-11）、scan時刻（B-9）    |
| 9   | `src/content/delete.js`         | ◎ `content-innertube-delete.test`（batch/dedupe/部分失敗/409 rescan）                  | `deleteOldestN` の順序復元失敗ログ、`rescanPool` 失敗時継続（B-4）                                                                                                                   |
| 10  | `src/content/controls.js`       | △ `content-main.test`（placeControlsBar配置 fallbacks）、表示/非表示は dispatch 経由   | watchdog再描画、`engineSelfDestruct`、テーマ/出現Observer、クリック成功・失敗トースト、`chromeContextAlive=false`                                                                    |
| 11  | `src/content/extract.js`        | × 直接テストなし（MAIN world classic script）                                          | 全分岐: `ytcfg.get` / `data_` / 例外時HTML fallback / REQUEST応答 / poll（B-10、T-4で追加）                                                                                          |
| 12  | `src/content/main.js`           | ◎ `content-main.test`+`diagnostics.test`（全dispatch・unknown・throw・ping・progress） | keySource=html/fallback のログ、`init` 二重ガード、未知type時に `ensureLifted` を先行（遅延のみ・見送り）、lift受信検証                                                              |
| 13  | `src/content/content.bundle.js` | ◎ `content-bundle.test`（vm読込）+ verifyの鮮度チェック                                | 生成物。手編集禁止。content/shared変更時は `npm run build` 必須                                                                                                                      |
| 14  | `src/background/engine.js`      | ◎ `playback.test`+`background-units.test`（cache・navigate各経路）                     | `readPoolCache` 期限切れ/不正形、`refreshPoolCache` 競合ガード、`engineRequest` 応答`!ok`（B-1）                                                                                     |
| 15  | `src/background/session.js`     | ◎ `background-units.test`+`playback.test`（bootstrap・recovery・競合）                 | `resolveSessionIndex` 既存値短絡、cacheに無いvideoId時の再取得（部分的）                                                                                                             |
| 16  | `src/background/quickwatch.js`  | ◎ `playback.test`+`background-units.test`（action3種・lock・message routing）          | `resumePendingNavigation` 成功系は間接、`pickNextQueuePosition` 空候補（最終件で間接）、`advanceAndRecord` 失敗時notify（B-8）                                                       |
| 17  | `src/background/index.js`       | △ `playback.test` が import しリスナ登録は実行。routingも実質使用                      | `tabs.onUpdated(complete)` のYT判定、`tabs.onRemoved`、`sidePanel` 不在fallback                                                                                                      |
| 18  | `src/panel/bridge.js`           | ◎ `panel-bridge.test`（send/fallback tab/再注入3回retry）                              | `ping` の keySource/status（T-6の一部）、`isTargetPlaylistUrl`（T-6で追加）                                                                                                          |
| 19  | `src/panel/state.js`            | △ `panel-bridge.test`/`playback.test` 経由で間接使用                                   | `loadSettings` 不正値補正、`loadCache` 不正形、`pushAudit`/`AUDIT_CAP`（T-2で追加）                                                                                                  |
| 20  | `src/panel/list.js`             | △ `playback.test` の sync 経由で renderList 実行。badge/channel未検証                  | 200件超チャンク描画（B-6）、badge の nodelete/partial、`renderChannelFilter` 現在値消失時リセット、行ボタンcallback                                                                  |
| 21  | `src/panel/log.js`              | △ `diagnostics.test`（renderFailure/clearFailure）                                     | `mk` の属性分岐、`download`、`log`（無上限成長・見送り）、`setBusy`、`formatFailureMessage` の状態抽出                                                                               |
| 22  | `src/panel/quickwatch.js`       | △ `playback.test`（syncPlayback中心）                                                  | `qwPoll` 自動送り閾値1.0分岐、`qwHighlight` 再試行、`handleActiveVideoDeleted`、`closeQuickwatch` のタブ遷移、random空プール                                                         |
| 23  | `src/panel/actions.js`          | × 直接テストなし（他モジュール経由のみ）                                               | `refresh`、`deleteOne`/undo（B-11b）、exports（B-5）、CSV import ループ全般                                                                                                          |
| 24  | `src/panel/index.js`            | × importするテストなし（自動initのため）                                               | `wire*`、`bindIntSetting`、tabリスナ、言語ボタン。id/i18nキーの機械照合は §2                                                                                                         |

補助ファイル: `index.html`/`panel.css` は静的。id参照（`$()` + querySelector）と
`data-i18n*` キーは機械照合済み（参照先なし・キー欠落なし）。
`_locales` parity はテスト済み。

## 2. 機械照合で問題なしだった項目

- i18n: JS内 `t('…')` と HTML `data-i18n*` の全キーが `MESSAGES.en` に存在（機械照合で欠落0件）。en/ja parity はテスト済み。
- MSG定数: 全送信側・受信側で定義済みキーのみ使用。`PAGE_EXTRACT/PAGE_REQUEST` は `extract.js` の `PAGE_MSG` と一致。
- panel id: JS参照がHTMLに無いもの 0件。
- `MANIFEST` の content script は `content.bundle.js`（ISOLATED）+ `extract.js`（MAIN）。

## 3. 不具合候補一覧（優先度順）

disposition: 修正済み / テスト追加済み / 見送り（理由つき）。着手時点は「予定」。

### P1

- **B-1 再注入先ファイルが存在しない** `src/background/engine.js:14`
  `ENGINE_FILES = ['src/content/loader.js']` はリポジトリにもパッケージにも存在しない。
  `panel/bridge.js:12` は正しく `content.bundle.js` を使用。
  content script 未注入タブ（拡張導入前の既存タブ等）で非DELETE要求の再注入が必ず失敗する。
  → disposition予定: 修正済み（`content.bundle.js` に是正 + 再注入動作テスト）

### P2

- **B-2 URL抽出が例外で落ちる / 短縮URL未対応** `src/shared/csv.js:131-148`
  実測: `extractVideoIdFromUrl('?v=%E0%A4%A')` が `URIError`（`decodeURIComponent`）。
  絶対URL形では `URL` が成功し文字化けしたIDを返す。`youtu.be/<id>`, `/shorts/<id>`, `/embed/<id>` は `''`。
  → disposition予定: 修正済み（decode失敗時は生値を返し例外を伝播しない + 短縮/ショート形対応 + テスト）
- **B-3 CSV parser がセル途中の引用符で誤動作** `src/shared/csv.js:73-129`
  実測: `parseCsvRows('a"b,c')` → `[["ab,c"]]`（引用符でクォート開始とみなしカンマを飲む）。
  → disposition予定: 修正済み（クォート開始はセル先頭のみ）+ テスト
- **B-4 `deleteOldestN` の負数・順序未復元** `src/content/delete.js:195-229`
  `slice(0, n)` のため `n=-1` で「最後以外すべて削除」。また後段fetch/delete失敗時に並び順が戻らない（try/finallyなし）。
  panel送信元は現状無いが、メッセージ入口は存在する。
  → disposition予定: 修正済み（n を0以上に丸め + finallyで復元）+ テスト
- **B-5 JSONバックアップでmetadataが常にnull** `src/panel/actions.js:167-175` / `src/shared/playlist.js:170-181`
  `buildExportPayload(state)` は `state.meta` を `metadata` として読まない。
  実測: state同形オブジェクトで `metadata === null`。
  → disposition予定: 修正済み（呼び出し側で明示マッピング）+ テスト
- **B-6 `renderList` のチャンク描画競合** `src/panel/list.js:137-152`
  200件超で `requestAnimationFrame` 連続描画中、再描画されると旧stepがクリア後に残件を append し旧一覧が混ざる。
  → disposition予定: 修正済み（世代カウンタで古いstepを無効化）+ テスト

### P3

- **B-7 `parseLenSec` が不正な分・秒を受け入れる** `src/shared/playlist.js:106-112`
  実測: `'1:90'`→150、`'90:70'`→5470、`'1:75:00'`→8100。秒≥60・3部形式の分≥60を拒否すべき。
  → disposition予定: 修正済み + テスト
- **B-8 `new URL(タブURL)` の例外が素通し** `src/background/quickwatch.js:28`
  `tab.url` が空/未設定だと `TypeError: Invalid URL` がそのままUIへ出て、意図した「YouTubeページでない」エラーにならない。
  → disposition予定: 修正済み（空URLを専用エラーに寄せる）+ テスト
- **B-9 scan.startedAt が終了時刻と同じ** `src/content/innertube.js:280,328`
  開始時刻を取らず返却時に `nowIso()` を2回呼ぶため常に startedAt≒finishedAt。
  → disposition予定: 修正済み（開始時に取得）+ テスト
- **B-10 `LOGGED_IN` がliftされず診断分岐が死んでいる** `src/content/extract.js:22-48` / `src/content/main.js:141`
  main は `getYtcfgValue('LOGGED_IN')` を見るが extract がそのキーを拾わない。
  → disposition予定: 修正済み（lift対象に追加）+ vmテスト（T-4）
- **B-11 `getCookie` の `decodeURIComponent` 例外** `src/content/innertube.js:156-166`
  不正な `%` 列を含むcookie値で `URIError` がauth生成前に伝播する。
  → disposition予定: 修正済み（失敗時は生値）+ テスト
- **B-11b undo再挿入で古い `setVideoId` が残る** `src/panel/actions.js:104-115`
  削除取消しはサーバー側で新しいoccurrenceを作るため旧setVideoIdは失効するはずで、
  そのまま再挿入すると次回削除が `allowRescan:false` で失敗し得る。実機では未確認。
  → disposition予定: 修正済み（再挿入時に `setVideoId` を落として videoId削除に寄せる）+ テスト
- **B-12 `CONFIG.VERSION` が実版数と不一致** `src/shared/playlist.js:30`
  `'1.0.0'` のまま（manifest/package は `1.3.1`）。JSONバックアップ・監査exportの `version` に出る。
  → disposition予定: 修正済み（manifest と同値に是正 + ドリフト検出テスト）
- **B-13 CSV式インジェクション** `src/shared/csv.js:39-52`
  タイトル/チャンネルが `=`,`+`,`-`,`@` 始まりだとExcel等で式として解釈され得る。
  videoId（`-`始まりがあり得る）には適用しないよう自由文字列セルだけに防御すること。
  → disposition予定: 修正済み（title/channel のみ先頭 `'` 防御）+ テスト
- **B-14 `SET_SORT` が小数orderを受け入れる** `src/content/main.js:222-228`
  `Number.isFinite` のみで `1.5` をAPIへ渡す。panelは整数しか送らない。
  → disposition予定: 修正済み（整数でない場合はエラー）+ テスト

### テスト追加のみ（不具合なし）

- **T-1** `messages.js` の不可用時ガード（sendToTab/sendRuntime）
- **T-2** `panel/state.js` の `loadSettings` 補正 / `loadCache` 不正形 / `pushAudit` cap
- **T-3** `innertube.js` の `getClientContext` 既定値・visitorData省略、`getSessionIndex`
- **T-4** `extract.js` 全体をvmで実行（`ytcfg.get`経路 / `data_`経路 / REQUEST応答）
- **T-5** `i18n.js` の `onLangChange` 解除
- **T-6** `panel/bridge.js` の `isTargetPlaylistUrl`（otherPlaylistsの門）

### 見送り（理由つき）

- **D-1 controls のObserver/watchdog/theme分岐**: MutationObserver・実タイマ・レイアウト依存。
  実Chromeでの確認が禁止されており、Node stubでは意味のある検証にならない。
  配置計算（placeControlsBar）はテスト済みのため残りを実機確認事項として残す。
- **D-2 `background/index.js` のタブイベント分岐**: handler本体はテスト済みで、残りは薄い配線。
  実タブイベントは実Chromeが必要。
- **D-3 `panel/index.js` の配線全般**: import時点で自動initが走るためNodeでの分離が困難。
  id・i18nキーは機械照合済み（§2）。DOM配線の最終確認は実機。
- **D-4 MAIN world内関数本体**（`playbackStarted`/`trySpaNavigation`/`assertCurrentVideo` のfunc）:
  Nodeハーネスは関数名でモックするため本体は未実行。実ページでのみ検証可能。
- **D-5 `refreshPoolCache` の fire-and-forget**: Service Worker の延命は実Chrome次第（handoff「次の一手」1）。
  cacheはTTLと削除前再取得で守られているため現設計を維持。
- **D-6 parser の lockup位置依存・循環ガード**: 実API応答は非循環JSONで形状はfixtureで固定済み。
  現行形状が崩れた場合の検出は実データ取得が必要。
- **D-7 `panel/log.js` の無上限成長**: ログは低頻度（scan/delete単位）で、切捨て仕様の是非は実使用量次第。
- **D-8 `computeStats`/`filterEntries` の NaN**: parserが percent を 0..100 にclamp済みで到達不能。
- **D-9 `buildIssueUrl` への異常なcode長**: 呼び出し側はFailureCode列挙型のみで到達不能。
- **D-10 未知メッセージtypeが `ensureLifted` を先行**: 遅延のみで実害なし（raw HTML取得も並行）。
- **D-11 `bindIntSetting` の表示値クランプ（autodel以外）**: 保存値自体はclamp済みで表示だけ古い軽微なUX問題。
- **D-12 `youtubeiRequest` のJSON失敗時retry（非冪等なedit）**: 削除側は `deleteWithRecovery` の
  readbackで二重削除を防ぐ設計がテスト済み。browse側は冪等。
- **D-13 同一videoIdの重複occurrence**: Watch Later は一意が前提で、recovery側の重複検出はテスト済み。

## 4. 進捗記録

- ベースライン: `npm run verify` 成功、103 tests pass、0 fail（着手時）。
- 最終形: `npm run verify` 成功、129 tests pass、0 fail（103→129、+26件）。

## 5. 最終disposition

全件が「修正済み」「テスト追加済み」「理由つき見送り」のいずれかであることを確認した。

| 件                            | disposition        | 根拠                                                                                                                                               |
| ----------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-1 再注入ファイル不存在      | 修正済み           | `ENGINE_FILES` を `content.bundle.js` に是正。テスト `engineRequest: reinjects files that ship with the extension…`（実在チェック付きハーネス）    |
| B-2 URL抽出の例外・短縮URL    | 修正済み           | decode失敗時生値返却、`youtu.be`/`shorts`/`embed` 対応。テスト3件（csv）                                                                           |
| B-3 CSV途中引用符             | 修正済み           | クォート開始をセル先頭のみに限定（複雑度維持のため引用内処理を `consumeQuotedChar` へ抽出、動作不変）。テスト `parseCsvRows: quote in the middle…` |
| B-4 deleteOldestN負数・未復元 | 修正済み           | 件数を0以上に丸め、順序変更〜削除をtry/finallyで囲み復元を保証。テスト2件                                                                          |
| B-5 バックアップmetadata欠落  | 修正済み           | `buildExportPayload({metadata: state.meta, …})` に明示マッピング。テスト `exportJson: backup payload carries…`                                     |
| B-6 renderList競合            | 修正済み           | 世代カウンタで旧stepを無効化。テスト `renderList: a superseded chunked render…`（250件→3件入替）                                                   |
| B-7 parseLenSec範囲           | 修正済み           | 秒≥60・3部形式分≥60をnull化（2部の分≥60は許容）。テスト追加                                                                                        |
| B-8 空タブURLの例外素通し     | 修正済み           | 不正/空URLを `errNotYoutubePage` に寄せる。テスト `playbackAction: tab without a URL…`                                                             |
| B-9 scan.startedAt            | 修正済み           | 開始時に取得。テスト `scan.startedAt is captured before fetching`                                                                                  |
| B-10 LOGGED_IN未lift          | 修正済み           | `extract.js` の両経路（`get`/`data_`）でlift対象に追加。vmテスト2件                                                                                |
| B-11 cookie decode例外        | 修正済み           | 失敗時は生値をsecretとして使う。テスト `malformed percent-escape in SAPISID cookie…`                                                               |
| B-11b undoの旧setVideoId      | 修正済み           | 再挿入時に `setVideoId: null`（次回削除はvideoId指定になる）。テスト `undoDelete: reinserted entry…`                                               |
| B-12 CONFIG.VERSION不一致     | 修正済み           | manifest同値 `1.3.1` に是正しドリフト検出テストを追加                                                                                              |
| B-13 CSV式インジェクション    | 修正済み           | title/channelのみ先頭 `'` 防御（videoIdは対象外）。テスト `serializeCsv: formula-leading…`                                                         |
| B-14 SET_SORT小数order        | 修正済み           | 整数でなければAPIを呼ばずエラー。テスト（dispatchに1.5ケース追加、API到達なしも検証）                                                              |
| T-1 messages不可用ガード      | テスト追加済み     | `messages: sendToTab/sendRuntime reject…`                                                                                                          |
| T-2 state補正群               | テスト追加済み     | loadSettings/loadCache/pushAudit cap の3テスト                                                                                                     |
| T-3 getClientContext等        | テスト追加済み     | 既定値・visitorData・SESSION_INDEX空値                                                                                                             |
| T-4 extract.js全体            | テスト追加済み     | vm実行3テスト（get経路/data_経路/REQUEST再lift）                                                                                                   |
| T-5 onLangChange解除          | テスト追加済み     | 解除後通知なし・例外リスナ隔離                                                                                                                     |
| T-6 isTargetPlaylistUrl       | テスト追加済み     | WL固定・他プレイリストは設定時のみ許可                                                                                                             |
| D-1〜D-13                     | 見送り（理由つき） | §3の理由のとおり。実Chromeが必要なものは禁止条件のため未実施として記録する                                                                         |

変更ファイル: `src/` 10ファイル（background 2、content 4＋bundle再生成、panel 2、shared 2）、
テスト追加・拡張 9ファイル（新規3: `extract.test.js` / `panel-actions.test.js` / `shared-state.test.js`）。
既存ファイルの削除・移動なし。テスト条件の緩和なし（新規アサーションのみ追加）。
lint複雑度上限（15）に達した `parseCsvRows` は設定を緩めず内部helper抽出で適合させた。
