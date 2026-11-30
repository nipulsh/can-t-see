import { describe, expect, it, vi } from 'vitest';
import {
  configurePermissions,
  handleDisplayMediaRequests,
  hardenWebContents,
  isSafeExternalUrl,
  isTrustedRendererUrl,
} from '../../../src/main/security';

describe('isSafeExternalUrl', () => {
  it.each(['https://example.com/a?b=1', 'http://localhost:3000/'])('allows %s', (url) => {
    expect(isSafeExternalUrl(url)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    'data:text/html,<script>alert(1)</script>',
    'ms-msdt:/id PCWDiagnostic',
    'chrome://settings',
    'not a url',
    '',
  ])('blocks %s', (url) => {
    expect(isSafeExternalUrl(url)).toBe(false);
  });
});

describe('isTrustedRendererUrl', () => {
  const rendererFile = 'C:\\app\\out\\renderer\\index.html';

  it('trusts the dev server origin in development', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/index.html', { devServerUrl: 'http://localhost:5173', rendererFile })).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/', { devServerUrl: 'http://localhost:5173', rendererFile })).toBe(false);
  });

  it('trusts only our own index.html when built', () => {
    expect(isTrustedRendererUrl('file:///C:/app/out/renderer/index.html', { rendererFile })).toBe(true);
    expect(isTrustedRendererUrl('file:///C:/app/out/renderer/index.html#settings', { rendererFile })).toBe(true);
    expect(isTrustedRendererUrl('file:///C:/Users/me/Downloads/evil.html', { rendererFile })).toBe(false);
    expect(isTrustedRendererUrl('https://example.com', { rendererFile })).toBe(false);
    expect(isTrustedRendererUrl('', { rendererFile })).toBe(false);
  });
});

function fakeContents() {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  let openHandler: ((d: { url: string }) => { action: string }) | undefined;
  return {
    listeners,
    get openHandler() {
      return openHandler!;
    },
    setWindowOpenHandler: vi.fn((fn) => (openHandler = fn)),
    on: vi.fn((name: string, fn: (...args: unknown[]) => void) => void listeners.set(name, fn)),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('hardenWebContents', () => {
  it('never opens new Electron windows; asks before sending a safe link to the browser', async () => {
    const contents = fakeContents();
    const openExternal = vi.fn();
    const confirmOpen = vi.fn(async () => true);
    hardenWebContents(contents as never, { openExternal, confirmOpen, isAllowedNavigation: () => false });
    expect(contents.openHandler({ url: 'https://docs.example.com' })).toEqual({ action: 'deny' });
    await flush();
    expect(confirmOpen).toHaveBeenCalledWith('https://docs.example.com');
    expect(openExternal).toHaveBeenCalledWith('https://docs.example.com');
  });

  it('does not open the link when the user says no', async () => {
    const contents = fakeContents();
    const openExternal = vi.fn();
    hardenWebContents(contents as never, { openExternal, confirmOpen: async () => false, isAllowedNavigation: () => false });
    contents.openHandler({ url: 'https://phish.example' });
    await flush();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('never even asks about unsafe links', async () => {
    const contents = fakeContents();
    const confirmOpen = vi.fn(async () => true);
    const openExternal = vi.fn();
    hardenWebContents(contents as never, { openExternal, confirmOpen, isAllowedNavigation: () => false });
    contents.openHandler({ url: 'file:///C:/evil.exe' });
    await flush();
    expect(confirmOpen).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('blocks navigation away from the app', async () => {
    const contents = fakeContents();
    const openExternal = vi.fn();
    hardenWebContents(contents as never, { openExternal, confirmOpen: async () => true, isAllowedNavigation: (u) => u === 'app://ok' });
    const nav = contents.listeners.get('will-navigate')!;

    const allowed = { preventDefault: vi.fn() };
    nav(allowed, 'app://ok');
    expect(allowed.preventDefault).not.toHaveBeenCalled();

    const external = { preventDefault: vi.fn() };
    nav(external, 'https://example.com');
    expect(external.preventDefault).toHaveBeenCalled();
    await flush();
    expect(openExternal).toHaveBeenCalledWith('https://example.com');

    const dangerous = { preventDefault: vi.fn() };
    nav(dangerous, 'javascript:alert(1)');
    expect(dangerous.preventDefault).toHaveBeenCalled();
    await flush();
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it('blocks <webview> tags', () => {
    const contents = fakeContents();
    hardenWebContents(contents as never, { openExternal: vi.fn(), confirmOpen: async () => true, isAllowedNavigation: () => false });
    const e = { preventDefault: vi.fn() };
    contents.listeners.get('will-attach-webview')!(e);
    expect(e.preventDefault).toHaveBeenCalled();
  });
});

function fakeSession() {
  let request: ((wc: unknown, perm: string, cb: (ok: boolean) => void, details?: unknown) => void) | undefined;
  let check: ((wc: unknown, perm: string, origin: string, details?: unknown) => boolean) | undefined;
  let display: ((req: unknown, cb: (streams: unknown) => void) => void) | undefined;
  return {
    setPermissionRequestHandler: vi.fn((fn) => (request = fn)),
    setPermissionCheckHandler: vi.fn((fn) => (check = fn)),
    setDisplayMediaRequestHandler: vi.fn((fn) => (display = fn)),
    get request() {
      return request!;
    },
    get check() {
      return check!;
    },
    get display() {
      return display!;
    },
  };
}

const ours = { getURL: () => 'app://ours' };
const theirs = { getURL: () => 'https://evil.example' };
const trusted = (url: string) => url === 'app://ours';

describe('configurePermissions', () => {
  it('lets our page use the microphone and capture the computer audio, and nothing else', () => {
    const s = fakeSession();
    configurePermissions(s as never, trusted);
    const cb = vi.fn();
    s.request(ours, 'media', cb, { mediaTypes: ['audio'], requestingUrl: 'app://ours' });
    s.request(ours, 'display-capture', cb, { requestingUrl: 'app://ours' });
    s.request(ours, 'media', cb, { mediaTypes: ['video'], requestingUrl: 'app://ours' });
    s.request(ours, 'media', cb, { mediaTypes: ['audio', 'video'], requestingUrl: 'app://ours' });
    s.request(ours, 'geolocation', cb, { requestingUrl: 'app://ours' });
    s.request(ours, 'notifications', cb, { requestingUrl: 'app://ours' });
    s.request(theirs, 'media', cb, { mediaTypes: ['audio'], requestingUrl: 'https://evil.example' });
    s.request(theirs, 'display-capture', cb, { requestingUrl: 'https://evil.example' });
    expect(cb.mock.calls).toEqual([[true], [true], [false], [false], [false], [false], [false], [false]]);
  });

  it('permission checks follow the same rule', () => {
    const s = fakeSession();
    configurePermissions(s as never, trusted);
    expect(s.check(ours, 'media', 'app://', { mediaType: 'audio', requestingUrl: 'app://ours' })).toBe(true);
    expect(s.check(ours, 'display-capture', 'app://', { requestingUrl: 'app://ours' })).toBe(true);
    expect(s.check(ours, 'media', 'app://', { mediaType: 'video', requestingUrl: 'app://ours' })).toBe(false);
    expect(s.check(theirs, 'media', 'https://evil.example', { mediaType: 'audio' })).toBe(false);
    expect(s.check(theirs, 'display-capture', 'https://evil.example', {})).toBe(false);
    expect(s.check(ours, 'clipboard-read', 'app://', {})).toBe(false);
    expect(s.check(null, 'media', '', {})).toBe(false);
  });
});

describe('handleDisplayMediaRequests', () => {
  it('gives our page the computer audio (loopback) with a screen source', async () => {
    const s = fakeSession();
    const source = { id: 'screen:0:0', name: 'Entire screen' };
    handleDisplayMediaRequests(s as never, { isTrustedUrl: trusted, getScreenSource: async () => source as never });
    const cb = vi.fn();
    s.display({ frame: { url: 'app://ours' } }, cb);
    await flush();
    expect(cb).toHaveBeenCalledWith({ video: source, audio: 'loopback' });
  });

  it('refuses other pages and fails closed when there is no screen', async () => {
    const s = fakeSession();
    handleDisplayMediaRequests(s as never, { isTrustedUrl: trusted, getScreenSource: async () => undefined });
    const evil = vi.fn();
    s.display({ frame: { url: 'https://evil.example' } }, evil);
    const none = vi.fn();
    s.display({ frame: { url: 'app://ours' } }, none);
    await flush();
    expect(evil).toHaveBeenCalledWith({});
    expect(none).toHaveBeenCalledWith({});
  });
});
