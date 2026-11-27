/**
 * Internationalization dictionary and language state management.
 * @module shared/i18n
 */

/** @typedef {'en' | 'ja'} LangCode */
/** @typedef {(lang: LangCode) => void} LangChangeListener */

/** @type {string} */
export const LANG_KEY = 'wlmLang';

/** @type {Record<LangCode, Record<string, string>>} */
export const MESSAGES = {
  en: {
    // Panel HTML & header
    statusChecking: 'Checking connection...',
    langJa: '日本語',
    refreshTitle: 'Refresh',
    alwaysRandomLabel: 'Always random',
    alwaysRandomTitle: 'Always jump to a random video from the full list on Next/Skip',
    otherPlaylistsLabel: 'Other playlists',
    otherPlaylistsTitle: 'Operate the same way on playlists other than Watch Later',
    randomPlayLabel: 'Random Play',
    randomPlayTitle: 'Pick one random video from the full list and start playing',
    settingsSummary: 'Settings',
    searchPlaceholder: 'Search: title / channel',
    filterAll: 'All',
    filterUnwatched: 'Unwatched',
    filterWatched: 'Watched',
    exportBtn: 'Export',
    exportCsvBtn: 'Export CSV',
    importCsvBtn: 'Import CSV',
    csvScopeAll: 'All ({count})',
    csvScopeFiltered: 'Filtered ({count})',
    channelFilterLabel: 'Channel:',
    channelFilterAll: 'All channels ({count})',
    channelFilterItem: '{name} ({count})',
    auditBtn: 'Audit Log',
    batchLabel: 'Batch:',
    throttleLabel: 'Delay ms:',
    retriesLabel: 'Retries:',
    autoDelLabel: 'Auto-del %:',
    autoDelTitle: '0 = disabled. 100 = auto-delete only when watched to the end',
    miniControlsTitle: 'Backup controls when on-page buttons disappear (Quick Watch only)',
    miniNextLabel: 'Next (Delete)',
    miniNextTitle: 'Remove from list and go to next video (backup)',
    miniRandomLabel: 'Random (Delete)',
    miniRandomTitle: 'Remove and go to a random video from the full list (backup)',
    miniSkipLabel: 'Skip',
    miniSkipTitle: 'Go to next video without removing (backup)',
    qwLive: '▶ Playing',
    qwStopLabel: 'Stop',
    qwStopTitle: 'Stop playback and return to Watch Later',

    // On-page controls
    ctrlProcessing: 'Processing...',
    ctrlActionFailed: 'Action failed',
    ctrlNextLabel: 'Next (Delete)',
    ctrlNextTitle: 'Remove from Watch Later and play next',
    ctrlRandomLabel: 'Random (Delete)',
    ctrlRandomTitle: 'Remove from Watch Later and play random',
    ctrlSkipLabel: 'Skip',
    ctrlSkipTitle: 'Play next without removing',

    // Engine
    navLoadingNext: 'Loading next video...',
    apiKeySourceHtml: 'Using INNERTUBE_API_KEY from page HTML',
    apiKeySourceFallback: 'Using fallback INNERTUBE_API_KEY (page key unavailable)',
    errInvalidSortOrder: 'Invalid sort order',
    errUnknownRequest: 'Unknown request: {type}',
    logDeleteProgress: 'Deleted {done}/{total}: {title}',
    logRescanning: 'Rescanning to refresh state...',
    logRescanFailed: 'Rescan failed: {message}',
    logDeleteBatchFailed: 'Failed {count} item(s): {message}',
    logDeleteOldestStart: 'Sorting by oldest and deleting {n} item(s)...',
    logOrderRestored: 'Restored original sort order.',
    logOrderRestoreFailed: 'Failed to restore original sort order: {message}',
    errNoSapisid: 'SAPISID cookie not found. Are you signed in to YouTube?',
    errYoutubeiFailed: 'youtubei {path} failed ({status}): {text}',
    logPage1: 'Page 1: {count} items ({tokens} continuation tokens)',
    logPageN: 'Page {page}: {count} items (+{added} new)',
    errRemoveApiFailed: 'Delete API failed status={status}',
    errAddApiFailed: 'Add API failed status={status}',
    errSortApiFailed: 'Sort API failed status={status}',
    errSortConfirmFailed: 'Could not confirm sort order change (order={order}). Reload the page and try again.',
    exportNote: 'Pre-deletion inventory. Cannot be imported back to the playlist.',

    // Background worker
    errYoutubeConnect: 'Failed to connect to YouTube',
    errInvalidVideoUrl: 'Invalid video URL',
    errPlaybackNotStarted: 'Could not confirm video playback started. Check the YouTube play button and network.',
    errQueueEmpty: 'No playable videos in the list',
    errVideoNotInList: 'This video is not in the target list. Deletion skipped.',
    errVideoChanged: 'Playing video changed; deletion aborted',
    errWaitVideoLoad: 'Wait for the video to finish loading',
    errDeleteNoConfirm: 'API response did not confirm deletion',
    errRescanVerifyFailed: 'Could not verify list rescan result',
    errDuplicateVideo: 'Multiple entries for the same video; cannot identify target',
    errDeleteFailedRetry: 'Deletion failed; not advancing. First: {first} / Recheck: {recheck}',
    errUnknownAction: 'Unknown action',
    errBusyWait: 'Processing; please wait',
    errBusy: 'Processing',
    errNotYoutubePage: 'Please operate on a YouTube page',
    auditConfirmedAbsent: 'Confirmed absent on rescan',
    auditQuickWatchDelete: 'Quick Watch delete',
    errTabNavigateFailed: 'Deletion saved, but tab navigation failed: {message}',
    errNoYoutubeTab: 'No YouTube tab found',

    // Panel: bridge
    errNoYoutubeTabOpen: 'No YouTube tab found. Please open YouTube.',
    errEngineNoResponse: 'Engine not responding (please reload the YouTube page)',
    errEngineGeneric: 'Engine error',
    logFallbackApiKey: 'Using fallback API key (page key unavailable)',
    playlistWatchLater: 'Watch Later',
    statusConnectedTarget: 'Connected — on "{name}" page',
    statusConnectedOther: 'Connected — open playlist (list={pid}) to auto-refresh',
    logScanStart: 'Scanning...',
    logCacheRefreshing: 'Refreshing cache...',
    logRefreshDone: 'Updated: {count} items ({pages} pages)',
    statusConnected: 'Connected',
    logScanFailed: 'Scan failed: {message}',

    // Panel: list
    statsSummary: 'Total {total} | Unwatched {unwatched} | Watched {watched}',
    selectedCount: '{count} selected',
    badgeCannotDelete: 'Cannot delete',
    badgeWatched: 'Watched',
    badgeUnwatched: 'Unwatched',
    noTitle: '(No title)',
    btnPlay: 'Play',
    btnDelete: 'Delete',
    logDryRunDelete: '[Dry Run] Would delete: {title}',

    // Panel: delete
    undoDeleted: 'Deleted: {title}',
    undoBtn: 'Undo',
    logUndoSuccess: 'Undone: restored {title} to list',
    logUndoFailed: 'Undo failed: {title} ({message})',
    unknownChannel: 'Unknown',
    logApplyResult: '{label} done: {deleted} deleted',
    logApplyResultFailed: ' / {failed} failed',
    labelDelete: 'Delete',
    logDeleteFailed: 'Delete failed: {title} ({message})',

    // Panel: quickwatch
    qwQueueDone: 'Queue completed',
    logPlaying: 'Playing: {title}',
    logQueueAllDone: 'Processed all items in the queue.',
    logQwEnded: 'Quick Watch ended.',
    logRandomNoTarget: 'No videos available for random play.',
    logRandomPlay: 'Random play: {title}',
    logRandomFilterFailed: 'Random play: failed to switch filter ({message})',
    logCannotPlay: 'Cannot play this video because it is not deletable',
    logStartPlayFailed: 'Failed to start playback: {message}',

    // Panel: main
    logExported: 'Exported: {count} item(s)',
    logCsvExported: 'CSV exported: {count} item(s)',
    logAuditExported: 'Audit log exported: {count} item(s)',
    importProgress: 'Importing {done}/{total}...',
    importDone: 'Import complete: {added} added, {skipped} skipped, {failed} failed',
    importEmpty: 'No valid video IDs found in CSV.',
    logImportFailed: 'Import failed ({videoId}): {message}',
    statusError: 'Error: {message}',
    unhandledRejection: 'Unhandled rejection',
    logStartup: 'Watch Later Manager v{version} started.',

    // Diagnostics
    failApiShapeChanged: 'YouTube may have changed how Watch Later works. The extension needs an update.',
    failApiRejected: 'YouTube rejected the request (HTTP {status}). Try reloading the page.',
    failNotLoggedIn: 'YouTube sign-in could not be confirmed. Please check that you are signed in to YouTube.',
    failNetwork: 'Network error occurred while connecting to YouTube. Please check your internet connection.',
    failUnknown: 'An unexpected error occurred while fetching Watch Later.',
    reportIssueBtn: 'Report issue',
  },
  ja: {
    // Panel HTML & header
    statusChecking: '接続確認中...',
    langJa: '日本語',
    refreshTitle: '再読み込み',
    alwaysRandomLabel: '常にランダム',
    alwaysRandomTitle: '次へ・スキップで常に全リストからランダムな動画へ移動します',
    otherPlaylistsLabel: '他プレイリスト',
    otherPlaylistsTitle: '「後で見る」以外のプレイリストでも同じように操作します',
    randomPlayLabel: 'ランダム再生',
    randomPlayTitle: '全リストからランダムに1件選んで再生を開始します',
    settingsSummary: '設定',
    searchPlaceholder: '検索: タイトル / チャンネル',
    filterAll: 'すべて',
    filterUnwatched: '未視聴',
    filterWatched: '視聴済み',
    exportBtn: 'エクスポート',
    exportCsvBtn: 'CSV出力',
    importCsvBtn: 'CSV取込',
    csvScopeAll: '全件 ({count})',
    csvScopeFiltered: 'フィルタ結果 ({count})',
    channelFilterLabel: 'チャンネル:',
    channelFilterAll: 'すべてのチャンネル ({count})',
    channelFilterItem: '{name} ({count})',
    auditBtn: '監査ログ',
    batchLabel: 'バッチ:',
    throttleLabel: '間隔ms:',
    retriesLabel: '再試行:',
    autoDelLabel: '自動削除%:',
    autoDelTitle: '0=自動削除しない。100=最後まで見たときだけ自動削除',
    miniControlsTitle: 'メイン画面のボタンが消えた時の予備操作 (クイック視聴中のみ)',
    miniNextLabel: '次へ(削除)',
    miniNextTitle: 'リストから削除して次の動画へ (予備)',
    miniRandomLabel: 'ランダム(削除)',
    miniRandomTitle: '削除して全リストからランダムな動画へ (予備)',
    miniSkipLabel: 'スキップ',
    miniSkipTitle: '削除せずに次の動画へ (予備)',
    qwLive: '▶ 再生中',
    qwStopLabel: '停止',
    qwStopTitle: '再生をやめて「後で見る」ページへ戻る',

    // On-page controls
    ctrlProcessing: '処理中…',
    ctrlActionFailed: '操作に失敗しました',
    ctrlNextLabel: '次へ(削除)',
    ctrlNextTitle: 'ウォッチリストから削除して次の動画へ',
    ctrlRandomLabel: 'ランダム(削除)',
    ctrlRandomTitle: 'ウォッチリストから削除して全リストからランダムな動画へ',
    ctrlSkipLabel: 'スキップ',
    ctrlSkipTitle: '削除せずに次の動画へ',

    // Engine
    navLoadingNext: '次の動画を読み込み中…',
    apiKeySourceHtml: 'INNERTUBE_API_KEY をページ HTML から使用します',
    apiKeySourceFallback: 'INNERTUBE_API_KEY を取得できなかったため既定キーを使用します',
    errInvalidSortOrder: '並び順の指定が不正です',
    errUnknownRequest: '不明なリクエスト: {type}',
    logDeleteProgress: '削除 {done}/{total}: {title}',
    logRescanning: '再スキャンして状態を更新します...',
    logRescanFailed: '再スキャン失敗: {message}',
    logDeleteBatchFailed: '失敗 {count}件: {message}',
    logDeleteOldestStart: '最古順に並び替えて {n} 件削除します...',
    logOrderRestored: '元の並び順に戻しました。',
    logOrderRestoreFailed: '元の並び順への復元に失敗: {message}',
    errNoSapisid: 'SAPISID クッキーが見つかりません。YouTube にログインしていますか?',
    errYoutubeiFailed: 'youtubei {path} 失敗 ({status}): {text}',
    logPage1: '1ページ目: {count}件 (継続トークン {tokens}個)',
    logPageN: 'ページ {page}: {count}件 (+{added}件)',
    errRemoveApiFailed: '削除 API 失敗 status={status}',
    errAddApiFailed: '追加 API 失敗 status={status}',
    errSortApiFailed: '並び替え API 失敗 status={status}',
    errSortConfirmFailed:
      '並び順 (order={order}) への変更を確認できませんでした。ページを再読み込みして再試行してください。',
    exportNote: '削除前の目録です。このJSONからリストへ復元はできません。',

    // Background worker
    errYoutubeConnect: 'YouTubeとの接続に失敗しました',
    errInvalidVideoUrl: '動画URLが不正です',
    errPlaybackNotStarted: '動画の再生開始を確認できませんでした。YouTubeの再生ボタン・通信状態を確認してください',
    errQueueEmpty: '再生できる動画がリストにありません',
    errVideoNotInList: 'この動画は対象リストにありません。削除は行いません',
    errVideoChanged: '再生動画が変わったため削除を中止しました',
    errWaitVideoLoad: '動画の読み込み完了を待ってください',
    errDeleteNoConfirm: 'API応答に削除成功の確認がありません',
    errRescanVerifyFailed: 'リストの再取得結果を確認できません',
    errDuplicateVideo: '同じ動画の登録が複数あり削除対象を特定できません',
    errDeleteFailedRetry: '削除に失敗しました。次には進みません。初回: {first} / 再確認: {recheck}',
    errUnknownAction: '不明な操作です',
    errBusyWait: '処理中です。少し待ってください',
    errBusy: '処理中です',
    errNotYoutubePage: 'YouTubeのページで操作してください',
    auditConfirmedAbsent: 'リスト再取得で不在確認',
    auditQuickWatchDelete: 'クイック視聴削除',
    errTabNavigateFailed: '削除結果は保存済みですが、タブ移動に失敗しました: {message}',
    errNoYoutubeTab: 'YouTubeタブがありません',

    // Panel: bridge
    errNoYoutubeTabOpen: 'YouTube のタブがありません。YouTube を開いてください',
    errEngineNoResponse: 'エンジンが応答しません (YouTube のページを再読み込みしてください)',
    errEngineGeneric: 'エンジンエラー',
    logFallbackApiKey: 'ページの API キーを取得できなかったため既定キーを使用しています',
    playlistWatchLater: '後で見る',
    statusConnectedTarget: '接続OK — 「{name}」のページで使用中',
    statusConnectedOther: '接続OK — プレイリスト (list={pid}) のページを開くと自動で一覧を更新します',
    logScanStart: 'スキャン開始...',
    logCacheRefreshing: 'キャッシュ更新中...',
    logRefreshDone: '更新完了: {count}件 ({pages}ページ)',
    statusConnected: '接続OK',
    logScanFailed: 'スキャン失敗: {message}',

    // Panel: list
    statsSummary: '全{total} | 未視聴{unwatched} | 視聴済み{watched}',
    selectedCount: '{count} 件選択',
    badgeCannotDelete: '削除不可',
    badgeWatched: '視聴済み',
    badgeUnwatched: '未視聴',
    noTitle: '(タイトルなし)',
    btnPlay: '再生',
    btnDelete: '削除',
    logDryRunDelete: '[ドライラン] 削除予定: {title}',

    // Panel: delete
    undoDeleted: '削除: {title}',
    undoBtn: '取り消す',
    logUndoSuccess: '取り消し: {title} をリストに戻しました',
    logUndoFailed: '取り消しに失敗: {title} ({message})',
    unknownChannel: '不明',
    logApplyResult: '{label} 完了: {deleted}件削除',
    logApplyResultFailed: ' / {failed}件失敗',
    labelDelete: '削除',
    logDeleteFailed: '削除に失敗: {title} ({message})',

    // Panel: quickwatch
    qwQueueDone: 'キューを処理しました',
    logPlaying: '再生: {title}',
    logQueueAllDone: 'キューの全件を処理しました。',
    logQwEnded: 'クイック視聴を終了しました。',
    logRandomNoTarget: 'ランダム再生の対象がありません。',
    logRandomPlay: 'ランダム再生: {title}',
    logRandomFilterFailed: 'ランダム再生: 表示切替に失敗 ({message})',
    logCannotPlay: 'この動画は削除可能な対象ではないため再生できません',
    logStartPlayFailed: '再生開始に失敗: {message}',

    // Panel: main
    logExported: 'エクスポート: {count}件',
    logCsvExported: 'CSV出力: {count}件',
    logAuditExported: '監査ログ出力: {count}件',
    importProgress: '取込中 {done}/{total}...',
    importDone: '取込完了: 追加{added}件 / スキップ{skipped}件 / 失敗{failed}件',
    importEmpty: 'CSVに有効な動画IDが見つかりませんでした。',
    logImportFailed: '取込失敗 ({videoId}): {message}',
    statusError: 'エラー: {message}',
    unhandledRejection: '未処理の例外',
    logStartup: 'Watch Later Manager v{version} を起動しました。',

    // Diagnostics
    failApiShapeChanged: 'YouTube の「後で見る」の仕様が変更された可能性があります。拡張機能のアップデートが必要です。',
    failApiRejected: 'YouTube がリクエストを拒否しました (HTTP {status})。ページを再読み込みしてみてください。',
    failNotLoggedIn: 'YouTube へのログインを確認できませんでした。ログイン状態を確認してください。',
    failNetwork: 'YouTube への接続中にネットワークエラーが発生しました。インターネット接続を確認してください。',
    failUnknown: '「後で見る」の取得中に予期しないエラーが発生しました。',
    reportIssueBtn: '問題を報告',
  },
};

/**
 * Normalize a language value to `'en'` or `'ja'`.
 * @param {unknown} lang
 * @returns {LangCode}
 */
function normalizeLang(lang) {
  return lang === 'ja' ? 'ja' : 'en';
}

/**
 * Detect initial language from `chrome.i18n.getUILanguage()` if available.
 * @returns {LangCode}
 */
function detectInitialLang() {
  try {
    const ui =
      typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function'
        ? chrome.i18n.getUILanguage()
        : '';
    return /^ja\b/i.test(ui) ? 'ja' : 'en';
  } catch {
    return 'en';
  }
}

/** @type {LangCode} */
let currentLang = detectInitialLang();
/** @type {Set<LangChangeListener>} */
const listeners = new Set();
let storageListenerRegistered = false;

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn(currentLang);
    } catch {
      /* ignore */
    }
  }
}

function ensureStorageListener() {
  if (storageListenerRegistered) return;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[LANG_KEY]) return;
        const next = normalizeLang(changes[LANG_KEY].newValue);
        if (next !== currentLang) {
          currentLang = next;
          notifyListeners();
        }
      });
      storageListenerRegistered = true;
    }
  } catch {
    /* ignore */
  }
}

/**
 * Return the current active language code.
 * @returns {LangCode}
 */
export function getLang() {
  return currentLang;
}

/**
 * Subscribe to language changes.
 * @param {LangChangeListener} fn
 * @returns {() => void} Unsubscribe callback
 */
export function onLangChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Persist and switch the active language.
 * @param {unknown} lang
 * @returns {Promise<LangCode>}
 */
export async function setLang(lang) {
  const next = normalizeLang(lang);
  const changed = next !== currentLang;
  currentLang = next;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [LANG_KEY]: next });
    }
  } catch {
    /* ignore */
  }
  if (changed) notifyListeners();
  return next;
}

/**
 * Load saved language from `chrome.storage.local` and register storage change listener.
 * @returns {Promise<LangCode>}
 */
export async function initLang() {
  ensureStorageListener();
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const data = await chrome.storage.local.get(LANG_KEY);
      if (data && (data[LANG_KEY] === 'en' || data[LANG_KEY] === 'ja')) {
        const changed = data[LANG_KEY] !== currentLang;
        currentLang = data[LANG_KEY];
        if (changed) notifyListeners();
      }
    }
  } catch {
    /* ignore */
  }
  return currentLang;
}

/**
 * Translate a message key with optional `{name}` parameter interpolation.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function t(key, params) {
  const dict = MESSAGES[currentLang] || MESSAGES.en;
  const raw = Object.prototype.hasOwnProperty.call(dict, key)
    ? dict[key]
    : Object.prototype.hasOwnProperty.call(MESSAGES.en, key)
      ? MESSAGES.en[key]
      : key;
  if (!params || typeof params !== 'object') return raw;
  return raw.replace(/\{(\w+)\}/g, (match, name) =>
    params[name] !== undefined && params[name] !== null ? String(params[name]) : match,
  );
}

/**
 * Apply translations to elements matching `selector` using a `dataset` key.
 * @param {Document | Element} root
 * @param {string} selector
 * @param {string} dataKey
 * @param {(el: HTMLElement, text: string) => void} apply
 */
function applyI18nAttribute(root, selector, dataKey, apply) {
  for (const el of root.querySelectorAll(selector)) {
    if (!(el instanceof HTMLElement)) continue;
    const key = el.dataset[dataKey];
    if (key) apply(el, t(key));
  }
}

/**
 * Apply translations to DOM elements under `root` with `data-i18n*` attributes.
 * @param {Document | Element | null} [root]
 */
export function applyI18n(root = typeof document !== 'undefined' ? document : null) {
  if (!root) return;
  if (typeof document !== 'undefined' && root === document && document.documentElement) {
    document.documentElement.lang = currentLang;
  }
  applyI18nAttribute(root, '[data-i18n]', 'i18n', (el, text) => {
    el.textContent = text;
  });
  applyI18nAttribute(root, '[data-i18n-title]', 'i18nTitle', (el, text) => {
    el.title = text;
  });
  applyI18nAttribute(root, '[data-i18n-placeholder]', 'i18nPlaceholder', (el, text) => {
    if (el instanceof HTMLInputElement) el.placeholder = text;
  });
}

initLang();
