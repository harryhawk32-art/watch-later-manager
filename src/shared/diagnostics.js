/**
 * Failure classification and GitHub issue URL builder with PII redaction.
 * @module shared/diagnostics
 */

/** @typedef {'NOT_LOGGED_IN' | 'API_SHAPE_CHANGED' | 'API_REJECTED' | 'NETWORK' | 'UNKNOWN'} FailureCode */

/**
 * @typedef {object} FailureClassificationInput
 * @property {number} [httpStatus]
 * @property {unknown} [error]
 * @property {boolean} [ytcfgOk]
 * @property {boolean} [loggedIn]
 * @property {number} [parsedCount]
 * @property {number} [expectedCount]
 */

/**
 * @typedef {object} IssueUrlInput
 * @property {FailureCode} code
 * @property {string} [version]
 * @property {string} [browser]
 * @property {string} [detail]
 */

const ISSUE_BASE_URL = 'https://github.com/harryhawk32-art/watch-later-manager/issues/new';
const MAX_DETAIL_LEN = 300;
const MAX_URL_LEN = 2000;

const SHAPE_ERROR_RE =
  /(?:unexpected|invalid|missing)\s+(?:response|structure|shape|format|json|data)|(?:structure|shape)\s+not\s+found|想定した構造が見つからない|構造が見つからない|playlistVideoListRenderer|ytInitialData/i;

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isNetworkError(err) {
  return err instanceof TypeError && /fetch|network/i.test(err.message);
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isShapeError(err) {
  if (err instanceof SyntaxError) return true;
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return SHAPE_ERROR_RE.test(msg);
}

/**
 * Classify a Watch Later fetch failure into a diagnostic code.
 * @param {FailureClassificationInput} [input]
 * @returns {FailureCode}
 */
export function classifyFailure(input = {}) {
  const { httpStatus, error, ytcfgOk, loggedIn, parsedCount, expectedCount } = input || {};
  if (httpStatus === 401 || loggedIn === false) return 'NOT_LOGGED_IN';
  if (typeof httpStatus === 'number' && httpStatus >= 400) return 'API_REJECTED';
  if (isNetworkError(error)) return 'NETWORK';
  if (ytcfgOk === false) return 'API_SHAPE_CHANGED';
  if (parsedCount === 0 && typeof expectedCount === 'number' && expectedCount > 0) return 'API_SHAPE_CHANGED';
  if (isShapeError(error)) return 'API_SHAPE_CHANGED';
  return 'UNKNOWN';
}

/**
 * Extract only the `Chrome/xxx` token from a User-Agent string.
 * @param {string | undefined} raw
 * @returns {string}
 */
function extractChromeVersion(raw) {
  const source = raw || (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '';
  const match = source.match(/Chrome\/[^\s)]+/);
  return match ? match[0] : 'Unknown';
}

/**
 * Redact URLs, email addresses, quoted strings, long tokens, and YouTube video IDs, then cap at 300 chars.
 * @param {string | undefined} raw
 * @returns {string}
 */
export function sanitizeDetail(raw) {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]')
    .replace(/"[^"\r\n]*"|'[^'\r\n]*'/g, '[redacted]')
    .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g, '[redacted]')
    .replace(/(?<![A-Za-z0-9])[A-Za-z0-9_-]{11}(?![A-Za-z0-9])/g, '[redacted]');
  return cleaned.slice(0, MAX_DETAIL_LEN);
}

/**
 * Build a pre-filled GitHub issue URL with PII removed and length bounded to 2000 characters.
 * @param {IssueUrlInput} input
 * @returns {string}
 */
export function buildIssueUrl({ code, version, browser, detail }) {
  const safeVersion = String(version || 'unknown').slice(0, 32);
  const safeBrowser = extractChromeVersion(browser);
  const title = `[${code}] Watch Later failure (v${safeVersion})`;
  let safeDetail = sanitizeDetail(detail);

  /** @param {string} d */
  const formatUrl = (d) => {
    const body = [
      `Code: ${code}`,
      `Version: ${safeVersion}`,
      `Browser: ${safeBrowser}`,
      `Detail: ${d || '(none)'}`,
    ].join('\n');
    return `${ISSUE_BASE_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  };

  let url = formatUrl(safeDetail);
  while (url.length > MAX_URL_LEN && safeDetail.length > 0) {
    safeDetail = safeDetail.slice(0, Math.max(0, safeDetail.length - 30));
    url = formatUrl(safeDetail);
  }
  return url.length <= MAX_URL_LEN ? url : formatUrl('');
}
