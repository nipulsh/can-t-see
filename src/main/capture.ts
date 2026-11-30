import { CaptureError } from './claude/errors';
import type { Screenshot } from './claude/prompt';

export interface Size {
  width: number;
  height: number;
}

/** The parts of Electron's NativeImage we use. */
export interface NativeImageLike {
  isEmpty(): boolean;
  getSize(): Size;
  resize(options: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): NativeImageLike;
  toJPEG(quality: number): Buffer;
}

export interface SourceLike {
  display_id: string;
  thumbnail: NativeImageLike;
}

export interface DisplayLike {
  id: number;
  size: Size;
  scaleFactor: number;
}

export interface CaptureDeps {
  desktopCapturer: {
    getSources(options: {
      types: Array<'screen' | 'window'>;
      thumbnailSize: Size;
      fetchWindowIcons?: boolean;
    }): Promise<SourceLike[]>;
  };
}

// The API limit is 5 MB per image *after* base64 encoding, which adds a third.
export const MAX_IMAGE_BYTES = 3_750_000;
const JPEG_QUALITIES = [85, 70, 55] as const;

export function captureSizeFor(display: DisplayLike): Size {
  return {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
}

export function fitWithin(size: Size, maxEdge: number): Size {
  const longest = Math.max(size.width, size.height);
  if (longest <= maxEdge) return { ...size };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

export function pickSource<T extends { display_id: string }>(sources: T[], displayId: number): T | undefined {
  return sources.find((s) => s.display_id === String(displayId)) ?? sources[0];
}

/**
 * Screenshots the display the overlay is on. The overlay itself is not in the
 * picture: content protection hides it from every capture API, ours included.
 */
export async function captureScreen(
  input: CaptureDeps & { display: DisplayLike; maxEdge: number },
): Promise<Screenshot> {
  let sources: SourceLike[];
  try {
    sources = await input.desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: captureSizeFor(input.display),
      fetchWindowIcons: false,
    });
  } catch (err) {
    throw new CaptureError(err instanceof Error ? err.message : String(err));
  }

  const source = pickSource(sources, input.display.id);
  if (!source || source.thumbnail.isEmpty()) throw new CaptureError('no screen image was available.');

  let image = source.thumbnail;
  const target = fitWithin(image.getSize(), input.maxEdge);
  const current = image.getSize();
  if (target.width !== current.width || target.height !== current.height) {
    image = image.resize({ ...target, quality: 'best' });
  }

  for (const quality of JPEG_QUALITIES) {
    const jpeg = image.toJPEG(quality);
    if (jpeg.length <= MAX_IMAGE_BYTES) {
      return { data: jpeg.toString('base64'), mediaType: 'image/jpeg', ...target };
    }
  }
  throw new CaptureError('the screenshot is too large even at low quality. Lower the screenshot size in Settings.');
}
