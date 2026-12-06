import { describe, expect, it } from 'vitest';

import { isAllowedExternalUrl } from './external-url.js';

describe('isAllowedExternalUrl', () => {
  it('allows official legal URLs, docs, GitHub issues, kloda.app, and support mailto', () => {
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda/blob/main/SUPPORT_POLICY.md')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda/blob/main/PRIVACY_POLICY.md')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda/blob/main/TERMS_OF_USE.md')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda/blob/main/docs/DOCUMENTATION.md')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda')).toBe(true);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda/issues/new?title=%5BDesktop%5D%20Crash&body=Sample')).toBe(true);
    expect(isAllowedExternalUrl('https://kloda.app/privacy')).toBe(true);
    expect(isAllowedExternalUrl('mailto:ayhanbulut91@gmail.com?subject=%5BDesktop%5D%20Crash&body=Sample')).toBe(true);
  });

  it('blocks untrusted domains, protocols, and non-support email addresses', () => {
    expect(isAllowedExternalUrl('https://github.com/other/repo')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com/ayhanblt/kloda-fake')).toBe(false);
    expect(isAllowedExternalUrl('https://evil.com')).toBe(false);
    expect(isAllowedExternalUrl('http://github.com/ayhanblt/kloda')).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('mailto:someone-else@example.com')).toBe(false);
    expect(isAllowedExternalUrl('')).toBe(false);
    expect(isAllowedExternalUrl(null)).toBe(false);
    expect(isAllowedExternalUrl(123)).toBe(false);
    expect(isAllowedExternalUrl('https://kloda.app/\n')).toBe(false);
  });
});
