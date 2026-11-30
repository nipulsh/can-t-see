import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { ApiError as GeminiApiError } from '@google/genai';
import { CaptureError, describeError, isAbortError, redact } from '../../../src/main/claude/errors';

const apiError = (status: number, message = 'boom') =>
  Anthropic.APIError.generate(
    status,
    { type: 'error', error: { type: 'x', message } },
    message,
    new Headers(),
  );

describe('describeError', () => {
  it('explains a rejected API key without echoing anything secret', () => {
    const msg = describeError(apiError(401, 'invalid x-api-key sk-ant-SECRET'));
    expect(msg).toMatch(/API key/i);
    expect(msg).not.toContain('sk-ant-');
  });

  it('explains missing model access', () => {
    expect(describeError(apiError(403))).toMatch(/access/i);
  });

  it('explains rate limits', () => {
    expect(describeError(apiError(429))).toMatch(/rate limit/i);
  });

  it('explains overload and server errors', () => {
    expect(describeError(apiError(529))).toMatch(/overloaded|try again/i);
    expect(describeError(apiError(500))).toMatch(/try again/i);
  });

  it('passes the API message through for a bad request, without any API key in it', () => {
    const msg = describeError(apiError(400, 'messages.0: image too large; key sk-ant-abc123'));
    expect(msg).toContain('image too large');
    expect(msg).not.toMatch(/sk-ant-\w+/);
  });

  it('explains connection problems and timeouts', () => {
    expect(describeError(new Anthropic.APIConnectionError({ message: 'fetch failed' }))).toMatch(/reach/i);
    expect(describeError(new Anthropic.APIConnectionTimeoutError())).toMatch(/timed out/i);
  });

  it('explains screen capture failures', () => {
    expect(describeError(new CaptureError('no screens'))).toMatch(/capture the screen/i);
  });

  it('explains missing credentials, as the real SDK reports them (a plain Error)', () => {
    // Verified against @anthropic-ai/sdk 1.14: no key anywhere -> plain Error, not AnthropicError.
    const err = new Error(
      'Could not resolve authentication method. Expected one of apiKey, authToken, credentials, config, or profile to be set. Or for the "Authorization" header to be explicitly omitted',
    );
    expect(describeError(err)).toBe('No API key found. Add your API key in Settings.');
  });

  it('falls back to a generic message for unknown errors', () => {
    expect(describeError(new Error('weird'))).toMatch(/weird/);
    expect(describeError('a string')).toMatch(/went wrong/i);
  });
});

describe('isAbortError', () => {
  it('recognises SDK and DOM aborts only', () => {
    expect(isAbortError(new Anthropic.APIUserAbortError())).toBe(true);
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('nope'))).toBe(false);
  });
});

describe('describeError for Gemini', () => {
  const gemini = (status: number, message: string, code = 'INVALID_ARGUMENT') =>
    new GeminiApiError({ status, message: JSON.stringify({ error: { code: status, message, status: code } }) });

  it('explains an invalid Gemini key', () => {
    expect(describeError(gemini(400, 'API key not valid. Please pass a valid API key.'))).toMatch(/API key was rejected/);
  });

  it('explains missing access, rate limits and quota, and overload', () => {
    expect(describeError(gemini(403, 'Permission denied', 'PERMISSION_DENIED'))).toMatch(/access/i);
    expect(describeError(gemini(429, 'Resource exhausted', 'RESOURCE_EXHAUSTED'))).toMatch(/rate limit|quota/i);
    expect(describeError(gemini(503, 'The model is overloaded', 'UNAVAILABLE'))).toMatch(/overloaded|try again/i);
  });

  it('explains a model that does not exist (renamed or retired)', () => {
    expect(describeError(gemini(404, 'models/gemini-x is not found', 'NOT_FOUND'))).toMatch(/model/i);
  });

  it('passes the inner message of other bad requests through, without keys', () => {
    const msg = describeError(gemini(400, 'Request payload size exceeds the limit; key AIzaSyA1234567890abcdefghijklmnopqrstuv'));
    expect(msg).toContain('Request payload size exceeds the limit');
    expect(msg).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
  });
});

describe('redact', () => {
  it('removes Anthropic and Google API keys', () => {
    expect(redact('a sk-ant-api03-abc_DEF-123 b AIzaSyA1234567890abcdefghijklmnopqrstuv c')).toBe('a [redacted] b [redacted] c');
  });
});
