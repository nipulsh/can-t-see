import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  effectiveTranscriptionModel,
  isEnglishOnlyModel,
  whisperLanguage,
} from '../../../src/shared/types';

describe('transcription language', () => {
  it('defaults to automatic detection so Hindi and English both work', () => {
    expect(DEFAULT_SETTINGS.transcriptionLanguage).toBe('auto');
  });

  it('knows which models are English-only', () => {
    expect(isEnglishOnlyModel('base.en')).toBe(true);
    expect(isEnglishOnlyModel('small.en')).toBe(true);
    expect(isEnglishOnlyModel('base')).toBe(false);
    expect(isEnglishOnlyModel('small')).toBe(false);
    expect(isEnglishOnlyModel('large-v3-turbo')).toBe(false);
  });

  it('switches an English-only model to a multilingual one when the language is not English', () => {
    expect(effectiveTranscriptionModel('base.en', 'hindi')).toBe('small');
    expect(effectiveTranscriptionModel('small.en', 'auto')).toBe('small');
    expect(effectiveTranscriptionModel('base.en', 'english')).toBe('base.en');
    expect(effectiveTranscriptionModel('base', 'hindi')).toBe('base');
    expect(effectiveTranscriptionModel('large-v3-turbo', 'auto')).toBe('large-v3-turbo');
  });

  it('gives Whisper a language only when one is fixed and the model is multilingual', () => {
    expect(whisperLanguage('hindi', 'small')).toBe('hindi');
    expect(whisperLanguage('english', 'small')).toBe('english');
    expect(whisperLanguage('auto', 'small')).toBeUndefined();
    expect(whisperLanguage('english', 'base.en')).toBeUndefined();
  });
});
