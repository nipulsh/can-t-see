import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isSafeExternalUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

const normalise = (p: string) => {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/** True only for our own renderer page: the dev server in development, our index.html when built. */
export function isTrustedRendererUrl(
  url: string,
  where: { devServerUrl?: string; rendererFile: string },
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (where.devServerUrl) return parsed.origin === new URL(where.devServerUrl).origin;
  if (parsed.protocol !== 'file:') return false;
  try {
    return normalise(fileURLToPath(parsed)) === normalise(where.rendererFile);
  } catch {
    return false;
  }
}

interface WebContentsLike {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  on(event: 'will-navigate', listener: (event: { preventDefault(): void; url?: string }, url: string) => void): void;
  on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): void;
}

/**
 * The page can never navigate or open windows. Clicking an http(s) link in an
 * answer asks first (answers can echo text from the screen, including bad links),
 * then opens it in the default browser.
 */
export function hardenWebContents(
  contents: WebContentsLike,
  opts: {
    openExternal(url: string): unknown;
    confirmOpen(url: string): Promise<boolean>;
    isAllowedNavigation(url: string): boolean;
  },
): void {
  const openSafely = (url: string) => {
    if (!isSafeExternalUrl(url)) return;
    void opts
      .confirmOpen(url)
      .then((ok) => (ok ? opts.openExternal(url) : undefined))
      .catch(() => {});
  };
  contents.setWindowOpenHandler(({ url }) => {
    openSafely(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, legacyUrl) => {
    const url = event.url ?? legacyUrl;
    if (opts.isAllowedNavigation(url)) return;
    event.preventDefault();
    openSafely(url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

interface WebContentsUrl {
  getURL(): string;
}

interface SessionLike {
  setPermissionRequestHandler(
    handler: (
      wc: WebContentsUrl,
      permission: string,
      callback: (granted: boolean) => void,
      details: { mediaTypes?: string[]; requestingUrl?: string },
    ) => void,
  ): void;
  setPermissionCheckHandler(
    handler: (
      wc: WebContentsUrl | null,
      permission: string,
      requestingOrigin: string,
      details: { mediaType?: string; requestingUrl?: string },
    ) => boolean,
  ): void;
}

/**
 * Our page may use the microphone and capture the screen. Screen capture is only
 * ever answered with a screen + loopback audio by handleDisplayMediaRequests, and
 * the page keeps only the audio. Nothing else is granted, to anyone.
 */
export function configurePermissions(session: SessionLike, isTrustedUrl: (url: string) => boolean): void {
  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details?.requestingUrl ?? wc?.getURL() ?? '';
    const types = details?.mediaTypes ?? [];
    const micOnly = types.length > 0 && types.every((t) => t === 'audio');
    const allowed = (permission === 'media' && micOnly) || permission === 'display-capture';
    callback(allowed && isTrustedUrl(url));
  });
  session.setPermissionCheckHandler((wc, permission, _origin, details) => {
    if (!wc) return false;
    const allowed = (permission === 'media' && details?.mediaType === 'audio') || permission === 'display-capture';
    return allowed && isTrustedUrl(details?.requestingUrl ?? wc.getURL());
  });
}

interface DisplayMediaSession {
  setDisplayMediaRequestHandler(
    handler: (request: { frame?: { url: string } | null }, callback: (streams: object) => void) => void,
  ): void;
}

/**
 * getDisplayMedia from our page gets the computer's audio (Windows loopback).
 * A screen source has to come with it; the page drops the video track at once.
 */
export function handleDisplayMediaRequests(
  session: DisplayMediaSession,
  opts: { isTrustedUrl(url: string): boolean; getScreenSource(): Promise<object | undefined> },
): void {
  session.setDisplayMediaRequestHandler((request, callback) => {
    if (!opts.isTrustedUrl(request.frame?.url ?? '')) {
      callback({});
      return;
    }
    opts
      .getScreenSource()
      .then((source) => callback(source ? { video: source, audio: 'loopback' } : {}))
      .catch(() => callback({}));
  });
}
