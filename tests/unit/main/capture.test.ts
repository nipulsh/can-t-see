import { describe, expect, it, vi } from 'vitest';
import {
  captureScreen,
  captureSizeFor,
  fitWithin,
  MAX_IMAGE_BYTES,
  pickSource,
  type CaptureDeps,
} from '../../../src/main/capture';
import { CaptureError } from '../../../src/main/claude/errors';

interface FakeImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(opts: { width: number; height: number; quality?: string }): FakeImage;
  toJPEG(quality: number): Buffer;
}

function fakeImage(width: number, height: number, bytesForQuality: (q: number) => number = () => 1000): FakeImage {
  return {
    isEmpty: () => width === 0 || height === 0,
    getSize: () => ({ width, height }),
    resize: vi.fn((opts) => fakeImage(opts.width, opts.height, bytesForQuality)),
    toJPEG: vi.fn((q: number) => Buffer.alloc(bytesForQuality(q), 7)),
  };
}

const display = { id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1.5 };

function deps(sources: Array<{ display_id: string; thumbnail: FakeImage }>): CaptureDeps & {
  getSources: ReturnType<typeof vi.fn>;
} {
  const getSources = vi.fn(async () => sources);
  return { desktopCapturer: { getSources }, getSources } as never;
}

describe('captureSizeFor', () => {
  it('asks for the physical pixel size of the display', () => {
    expect(captureSizeFor(display)).toEqual({ width: 2880, height: 1620 });
  });
});

describe('fitWithin', () => {
  it('scales the longest edge down to the limit, keeping the aspect ratio', () => {
    expect(fitWithin({ width: 2880, height: 1620 }, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(fitWithin({ width: 1080, height: 1920 }, 1280)).toEqual({ width: 720, height: 1280 });
  });

  it('never scales up', () => {
    expect(fitWithin({ width: 800, height: 600 }, 1920)).toEqual({ width: 800, height: 600 });
  });

  it('never returns a zero dimension for extreme aspect ratios', () => {
    expect(fitWithin({ width: 10000, height: 1 }, 1000)).toEqual({ width: 1000, height: 1 });
  });
});

describe('pickSource', () => {
  const a = { display_id: '2', thumbnail: fakeImage(1, 1) };
  const b = { display_id: '1', thumbnail: fakeImage(1, 1) };

  it('picks the screen the overlay is on', () => {
    expect(pickSource([a, b], 1)).toBe(b);
  });

  it('falls back to the first screen when ids do not match (some drivers leave display_id empty)', () => {
    expect(pickSource([a], 99)).toBe(a);
  });

  it('returns undefined when there are no screens', () => {
    expect(pickSource([], 1)).toBeUndefined();
  });
});

describe('captureScreen', () => {
  it('captures the overlay screen at full resolution, scales it down and returns base64 JPEG', async () => {
    const image = fakeImage(2880, 1620);
    const d = deps([{ display_id: '1', thumbnail: image }]);
    const shot = await captureScreen({ ...d, display, maxEdge: 1920 });
    expect(d.getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 2880, height: 1620 },
      fetchWindowIcons: false,
    });
    expect(image.resize).toHaveBeenCalledWith({ width: 1920, height: 1080, quality: 'best' });
    expect(shot).toEqual({
      data: Buffer.alloc(1000, 7).toString('base64'),
      mediaType: 'image/jpeg',
      width: 1920,
      height: 1080,
    });
  });

  it('does not resize when the screen is already small enough', async () => {
    const image = fakeImage(1280, 720);
    const shot = await captureScreen({ ...deps([{ display_id: '1', thumbnail: image }]), display, maxEdge: 1920 });
    expect(image.resize).not.toHaveBeenCalled();
    expect(shot.width).toBe(1280);
  });

  it('lowers JPEG quality until the image fits the API size limit', async () => {
    const image = fakeImage(1920, 1080, (q) => (q > 70 ? MAX_IMAGE_BYTES + 1 : 500));
    const shot = await captureScreen({ ...deps([{ display_id: '1', thumbnail: image }]), display, maxEdge: 1920 });
    expect(Buffer.from(shot.data, 'base64').length).toBe(500);
  });

  it('fails with CaptureError when even low quality is too large', async () => {
    const image = fakeImage(1920, 1080, () => MAX_IMAGE_BYTES + 1);
    await expect(
      captureScreen({ ...deps([{ display_id: '1', thumbnail: image }]), display, maxEdge: 1920 }),
    ).rejects.toBeInstanceOf(CaptureError);
  });

  it('fails with CaptureError when there is no screen or the thumbnail is empty', async () => {
    await expect(captureScreen({ ...deps([]), display, maxEdge: 1920 })).rejects.toBeInstanceOf(CaptureError);
    await expect(
      captureScreen({ ...deps([{ display_id: '1', thumbnail: fakeImage(0, 0) }]), display, maxEdge: 1920 }),
    ).rejects.toBeInstanceOf(CaptureError);
  });

  it('wraps a desktopCapturer failure in CaptureError', async () => {
    const getSources = vi.fn(async () => {
      throw new Error('denied');
    });
    await expect(
      captureScreen({ desktopCapturer: { getSources }, display, maxEdge: 1920 } as never),
    ).rejects.toBeInstanceOf(CaptureError);
  });
});
