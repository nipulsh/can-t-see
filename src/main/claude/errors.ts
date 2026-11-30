import Anthropic from '@anthropic-ai/sdk';
import { ApiError as GeminiApiError } from '@google/genai';

export class CaptureError extends Error {
  override name = 'CaptureError';
}

// Anthropic keys (sk-ant-…) and Google API keys (AIza…).
const API_KEY_PATTERN = /sk-ant-[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,}/g;

/** Removes anything that looks like an API key. */
export function redact(text: string): string {
  return text.replace(API_KEY_PATTERN, '[redacted]');
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof Anthropic.APIUserAbortError) return true;
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

const KEY_REJECTED = 'Your API key was rejected. Check it in Settings.';
const NO_ACCESS = "This API key doesn't have access to the model.";
const RATE_LIMITED = 'Rate limited by the API (or out of quota). Wait a moment and try again.';
const OVERLOADED = 'The AI service is overloaded or having trouble right now. Try again in a moment.';

/** Gemini errors carry the API's JSON as their message; pull out the human part. */
function geminiDetail(err: GeminiApiError): string {
  try {
    const parsed = JSON.parse(err.message) as { error?: { message?: string } };
    return parsed.error?.message ?? err.message;
  } catch {
    return err.message;
  }
}

function describeGemini(err: GeminiApiError): string {
  const detail = redact(geminiDetail(err));
  if (err.status === 400 && /api key not valid|api_key_invalid/i.test(detail)) return KEY_REJECTED;
  if (err.status === 401) return KEY_REJECTED;
  if (err.status === 403) return NO_ACCESS;
  if (err.status === 404) return "The model wasn't found. It may have been renamed or retired.";
  if (err.status === 429) return RATE_LIMITED;
  if (err.status >= 500) return OVERLOADED;
  return err.status === 400
    ? `The API rejected the request: ${detail}`
    : `The API returned an error (${err.status}): ${detail}`;
}

/** A short, human message for the overlay. Never includes secrets. */
export function describeError(err: unknown): string {
  if (err instanceof CaptureError) return `Couldn't capture the screen: ${redact(err.message)}`;
  if (err instanceof GeminiApiError) return describeGemini(err);
  if (err instanceof Anthropic.APIUserAbortError) return 'Cancelled.';
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'The request timed out. Try again.';
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the AI service. Check your internet connection.";
  if (err instanceof Anthropic.AuthenticationError) return KEY_REJECTED;
  if (err instanceof Anthropic.PaymentRequiredError) {
    return 'Your Anthropic account is out of credit. Add credit in the Claude Console.';
  }
  if (err instanceof Anthropic.PermissionDeniedError) return NO_ACCESS;
  if (err instanceof Anthropic.RateLimitError) return RATE_LIMITED;
  if (err instanceof Anthropic.ContentTooLargeError) {
    return 'The request was too large. Lower the screenshot size in Settings, or press Ctrl+Alt+R to start over.';
  }
  if (err instanceof Anthropic.InternalServerError) return OVERLOADED;
  if (err instanceof Anthropic.APIError) {
    const detail = redact(err.apiMessage ?? err.message ?? '');
    return err.status === 400
      ? `The API rejected the request: ${detail}`
      : `The API returned an error (${err.status ?? 'unknown'}): ${detail}`;
  }
  // The Anthropic SDK throws a *plain* Error when it finds no credentials.
  if (err instanceof Error && /could not resolve authentication method/i.test(err.message)) {
    return 'No API key found. Add your API key in Settings.';
  }
  // A network failure from fetch (used by the Gemini SDK) surfaces as a TypeError.
  if (err instanceof TypeError && /fetch failed|network/i.test(err.message)) {
    return "Couldn't reach the AI service. Check your internet connection.";
  }
  if (err instanceof Error) return `Something went wrong: ${redact(err.message)}`;
  return 'Something went wrong.';
}
