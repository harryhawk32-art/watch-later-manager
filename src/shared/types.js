/**
 * Shared JSDoc type definitions for watch-later-manager.
 * Contains only JSDoc `@typedef` declarations and no runtime code.
 * @module shared/types
 */

/**
 * @typedef {object} WatchLaterEntry
 * @property {string} videoId
 * @property {string | null} [setVideoId]
 * @property {string} [title]
 * @property {string} [channelName]
 * @property {string} [channelId]
 * @property {string} [publishedTimeText]
 * @property {string} [lengthText]
 * @property {number | null} [percentWatched]
 * @property {string | null} [thumbnailUrl]
 */

/**
 * @typedef {object} WatchLaterSettings
 * @property {number} batchSize
 * @property {number} throttleMs
 * @property {number} scanThrottleMs
 * @property {number} retryDelayMs
 * @property {number} maxRetries
 * @property {number} autoDelPercent
 */

/**
 * @typedef {object} FilterOptions
 * @property {'all' | 'unwatched' | 'watched'} [filter]
 * @property {number} [maxLenMin]
 * @property {number} [autoDelPercent]
 * @property {string} [query]
 * @property {string} [channel]
 */

/**
 * @typedef {object} PlaylistStats
 * @property {number} total
 * @property {number} unwatched
 * @property {number} watched
 */

/**
 * @typedef {object} PlaylistMetadata
 * @property {string} playlistId
 * @property {string} [title]
 * @property {string} description
 * @property {string[]} stats
 * @property {number | null} reportedVideoCount
 */

/**
 * @typedef {object} SortMenuItem
 * @property {string} [title]
 * @property {boolean} selected
 * @property {number | null} playlistVideoOrder
 */

/**
 * @typedef {object} SortState
 * @property {string} [title]
 * @property {string} selectedTitle
 * @property {number | null} selectedOrder
 * @property {SortMenuItem[]} items
 */

/**
 * @typedef {object} ScanSummary
 * @property {number} pagesFetched
 * @property {string} startedAt
 * @property {string} finishedAt
 * @property {number} unique
 */

/**
 * @typedef {object} DeleteErrorItem
 * @property {string} [videoId]
 * @property {string} message
 */

/**
 * @typedef {object} DeleteResult
 * @property {WatchLaterEntry[]} deleted
 * @property {WatchLaterEntry[]} failed
 * @property {DeleteErrorItem[]} [errors]
 */

/**
 * @typedef {object} VideoProgress
 * @property {number} currentTime
 * @property {number | null} duration
 * @property {boolean} ended
 * @property {boolean} paused
 * @property {string | null} videoId
 */

/**
 * @typedef {object} AuditEntry
 * @property {string} at
 * @property {string} action
 * @property {string} videoId
 * @property {string | null | undefined} [setVideoId]
 * @property {string} [title]
 */

/**
 * @typedef {object} PlaybackSession
 * @property {boolean} active
 * @property {WatchLaterEntry[]} queue
 * @property {WatchLaterEntry[]} pool
 * @property {number} index
 * @property {string} playlistId
 * @property {number | string | null | undefined} [sessionIndex]
 * @property {boolean} [fromCache]
 * @property {boolean} [alwaysRandom]
 * @property {AuditEntry[]} [audit]
 * @property {boolean} [pending]
 * @property {string | null} [navigationPending]
 * @property {{ queue: WatchLaterEntry[], index: number }} [next]
 */

/**
 * @typedef {WatchLaterSettings & {
 *   filter: 'all' | 'unwatched' | 'watched',
 *   channel: string,
 *   query: string,
 *   alwaysRandom: boolean,
 *   otherPlaylists: boolean,
 * }} PanelSettings
 */

/**
 * @typedef {object} PanelState
 * @property {WatchLaterEntry[]} entries
 * @property {Record<string, unknown> | null} meta
 * @property {Record<string, unknown> | null} sortState
 * @property {boolean} busy
 * @property {string} playlistId
 */

/**
 * @typedef {object} QuickWatchState
 * @property {WatchLaterEntry[]} queue
 * @property {number} index
 * @property {boolean} active
 * @property {boolean} doing
 * @property {ReturnType<typeof setInterval> | null} timer
 * @property {number | null} tabId
 * @property {string} playlistId
 */

/**
 * @typedef {Record<string, unknown> & {
 *   INNERTUBE_API_KEY?: string,
 *   INNERTUBE_CLIENT_VERSION?: string,
 *   VISITOR_DATA?: string,
 *   HL?: string,
 *   GL?: string,
 *   SESSION_INDEX?: string | number | null,
 * }} YtCfg
 */

/**
 * @typedef {object} LiftedPayload
 * @property {YtCfg} [ytcfg]
 * @property {Record<string, unknown> | null} [ytInitialData]
 */

/**
 * @typedef {object} TabMessage
 * @property {string} [source]
 * @property {string} type
 * @property {string} [playlistId]
 * @property {number} [throttleMs]
 * @property {boolean} [quiet]
 * @property {WatchLaterEntry[]} [entries]
 * @property {Record<string, unknown>} [opts]
 * @property {string} [videoId]
 * @property {number} [n]
 * @property {number} [order]
 * @property {boolean} [enabled]
 */

/**
 * @typedef {object} PlaybackMessage
 * @property {string} [source]
 * @property {'get' | 'start' | 'stop' | 'settings' | 'navigate' | 'action'} [command]
 * @property {'next' | 'random' | 'skip'} [action]
 * @property {number} [tabId]
 * @property {string} [url]
 * @property {Partial<PlaybackSession>} [session]
 * @property {boolean} [alwaysRandom]
 */

/**
 * @typedef {TabMessage | PlaybackMessage | { source: 'wlm-playback', tabId: number, session: PlaybackSession } | { source: 'wlm-progress', text: string }} Message
 */

/**
 * @typedef {object} FailureInfo
 * @property {import('./diagnostics.js').FailureCode} code
 * @property {string} detail
 */

/**
 * @typedef {object} MessageResponse
 * @property {boolean} ok
 * @property {string} [error]
 * @property {FailureInfo} [failure]
 * @property {unknown} [result]
 * @property {PlaybackSession | null} [session]
 * @property {boolean} [isTarget]
 * @property {string} [playlistId]
 * @property {boolean} [ready]
 * @property {string} [keySource]
 * @property {boolean} [liftedYtcfg]
 * @property {boolean} [liftedInitialData]
 * @property {string | null} [sessionIndex]
 * @property {boolean} [controlsVisible]
 */

export {};
