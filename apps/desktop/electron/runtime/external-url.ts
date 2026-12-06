const MAX_EXTERNAL_URL_LENGTH = 8192;
const ALLOWED_GITHUB_REPO_PATH = '/ayhanblt/kloda';
const ALLOWED_SUPPORT_EMAIL = 'ayhanbulut91@gmail.com';

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates external URLs opened by the Desktop renderer via `shell.openExternal`
 * or `window.open` so only official Kloda web/repository pages and the support
 * email address are permitted.
 */
export function isAllowedExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_EXTERNAL_URL_LENGTH) {
    return false;
  }
  if (hasControlChar(url)) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol === 'https:') {
    if (parsed.hostname === 'kloda.app') {
      return true;
    }
    if (parsed.hostname === 'github.com') {
      return (
        parsed.pathname === ALLOWED_GITHUB_REPO_PATH ||
        parsed.pathname.startsWith(`${ALLOWED_GITHUB_REPO_PATH}/`)
      );
    }
    return false;
  }

  if (parsed.protocol === 'mailto:') {
    return parsed.pathname.toLowerCase() === ALLOWED_SUPPORT_EMAIL;
  }

  return false;
}
