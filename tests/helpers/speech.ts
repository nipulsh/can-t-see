import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const SPEECH_SENTENCE = 'Thanks for joining the call. What is your pricing for the enterprise plan?';
export const SPEECH_WAV = resolve('.cache/speech.wav');
export const MODEL_CACHE = resolve('.cache/models');

/** Makes a 16 kHz mono WAV with Windows' built-in speech synthesizer (once). */
export function ensureSpeechWav(path = SPEECH_WAV, text = SPEECH_SENTENCE): string {
  if (existsSync(path)) return path;
  mkdirSync(dirname(path), { recursive: true });
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    `$s.SetOutputToWaveFile('${path.replace(/'/g, "''")}', $f)`,
    `$s.Speak('${text.replace(/'/g, "''")}')`,
    '$s.Dispose()',
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  return path;
}

export function readWav16(path: string): Float32Array {
  const b = readFileSync(path);
  const format = b.readUInt16LE(20); // 1 = integer PCM, 3 = float
  const bits = b.readUInt16LE(34);
  let offset = 12;
  while (offset < b.length) {
    const id = b.toString('ascii', offset, offset + 4);
    const size = b.readUInt32LE(offset + 4);
    if (id === 'data') {
      const bytes = bits / 8;
      const out = new Float32Array(Math.floor(Math.min(size, b.length - offset - 8) / bytes));
      for (let i = 0; i < out.length; i++) {
        const at = offset + 8 + i * bytes;
        out[i] = format === 3 ? b.readFloatLE(at) : bits === 32 ? b.readInt32LE(at) / 2147483648 : b.readInt16LE(at) / 32768;
      }
      return out;
    }
    offset += 8 + size;
  }
  throw new Error('no data chunk in WAV');
}

export const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .split(/\s+/)
    .filter(Boolean);

export const HINDI_WAV_SOURCE = resolve('.cache/hindi-src.wav');
export const HINDI_WAV_16 = resolve('.cache/hindi-16bit.wav');

/** The recording as a plain 16-bit PCM WAV, the format Chromium's fake microphone expects. */
export function ensureHindiWav16(): string {
  if (existsSync(HINDI_WAV_16)) return HINDI_WAV_16;
  const samples = readWav16(HINDI_WAV_SOURCE);
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(HINDI_WAV_16, Buffer.concat([header, data]));
  return HINDI_WAV_16;
}
