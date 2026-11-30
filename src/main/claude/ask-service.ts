import { SUMMARY_QUESTION, type AppEvent, type Settings } from '../../shared/types';
import { abortError, PROVIDER_NAMES, type ModelProvider, type ModelResult, type ProviderId, type UserBlocks } from '../ai/provider';
import { CaptureError, describeError, isAbortError } from './errors';
import { Conversation } from './history';
import { buildSummaryContent, buildUserContent, SUMMARY_SYSTEM_PROMPT, SYSTEM_PROMPT, type Screenshot } from './prompt';

/** Where transcript context comes from (see TranscriptContext). */
export interface TranscriptSource {
  take(): { text: string; upTo: number } | null;
  commit(upTo: number): void;
  reset(): void;
  full(): string;
}

/** What an automatic answer asks the model; the transcript supplies what was actually said. */
export const AUTO_QUESTION =
  'Someone just said something in the conversation. If it was a question, answer it; if it asks me to respond, suggest what I should say. Keep it short.';

export interface AskOptions {
  /** An answer started by the app because a question was heard: transcript only, no screenshot. */
  auto?: { heard: string };
}

export interface AnswerRecord {
  kind: 'ask' | 'summary';
  question: string;
  answer: string;
}

export interface AskServiceDeps {
  /** The AI to use for the next request (decided by the API key). */
  getProvider(): ModelProvider;
  capture(): Promise<Screenshot>;
  getSettings(): Settings;
  emit(event: AppEvent): void;
  conversation: Conversation;
  transcript?: TranscriptSource;
  onAnswer?(record: AnswerRecord): void;
  /** Overrides the provider's own history size limit (tests). */
  historyByteBudget?: number;
  log?(message: string, detail?: unknown): void;
}

interface ActiveRequest {
  id: number;
  controller: AbortController;
}

interface Prepared {
  provider: ModelProvider;
  system: string;
  history: unknown[];
  user: UserBlocks;
  /** Called with a finished, non-refused result that is still current. */
  onComplete(result: ModelResult): void;
}

/**
 * Runs one request at a time: screenshot + transcript -> AI -> streamed answer.
 * A new request cancels the one in flight. A turn is remembered only when it
 * finished normally and is still current, so the stored history always matches
 * what the API actually saw.
 */
export class AskService {
  private nextId = 0;
  private active: ActiveRequest | null = null;
  private answers: Array<{ question: string; answer: string }> = [];
  /** Which provider the stored history belongs to. */
  private historyProvider: ProviderId | null = null;

  constructor(private readonly deps: AskServiceDeps) {}

  get busy(): boolean {
    return this.active !== null;
  }

  cancel(): void {
    this.active?.controller.abort();
  }

  reset(): void {
    this.cancel();
    this.deps.conversation.reset();
    this.deps.transcript?.reset();
    this.answers = [];
    this.historyProvider = null;
    this.deps.emit({ type: 'conversation-reset', reason: 'user' });
  }

  ask(rawQuestion: string, options: AskOptions = {}): Promise<void> {
    return this.run(async ({ id, stillCurrent }) => {
      const { emit, conversation, transcript } = this.deps;
      const settings = this.deps.getSettings();
      const provider = this.deps.getProvider();
      const auto = options.auto;
      const question = auto ? AUTO_QUESTION : rawQuestion.trim();
      const shownQuestion = auto ? auto.heard.trim() : question;
      const useScreenshot = settings.attachScreenshot && !auto;

      const freshStart = (reason: 'limit' | 'provider') => {
        conversation.reset();
        transcript?.reset();
        emit({ type: 'conversation-reset', reason });
      };
      if (this.historyProvider && this.historyProvider !== provider.id) {
        // Each provider keeps history in its own format; a different key means a new chat.
        freshStart('provider');
      } else if (
        conversation.isFull ||
        conversation.approxBytes > (this.deps.historyByteBudget ?? provider.maxHistoryBytes)
      ) {
        freshStart('limit');
      }
      this.historyProvider = provider.id;
      emit({
        type: 'answer-started',
        requestId: id,
        question: shownQuestion,
        withScreenshot: useScreenshot,
        ...(auto ? { auto: true } : {}),
      });

      const context = transcript?.take() ?? null;
      if (!useScreenshot && !question && !context) {
        emit({
          type: 'answer-error',
          requestId: id,
          message: 'Type a question first. Screenshots are turned off in Settings.',
        });
        return null;
      }

      let screenshot: Screenshot | undefined;
      if (useScreenshot) {
        try {
          screenshot = await this.deps.capture();
        } catch (err) {
          throw err instanceof CaptureError ? err : new CaptureError(err instanceof Error ? err.message : String(err));
        }
        if (!stillCurrent()) throw abortError();
      }

      return {
        provider,
        system: SYSTEM_PROMPT,
        history: conversation.messages,
        user: buildUserContent({ question, screenshot, transcript: context?.text }),
        onComplete: (result) => {
          if (!result.turn) return;
          conversation.commit(result.turn);
          if (context) transcript?.commit(context.upTo);
          this.answers.push({ question: shownQuestion || '(help with my screen)', answer: result.text });
          this.deps.onAnswer?.({ kind: 'ask', question: shownQuestion, answer: result.text });
        },
      };
    });
  }

  summarize(): Promise<void> {
    return this.run(async ({ id }) => {
      const { emit } = this.deps;
      emit({ type: 'answer-started', requestId: id, question: SUMMARY_QUESTION, withScreenshot: false });
      const transcript = this.deps.transcript?.full() ?? '';
      if (!transcript.trim() && this.answers.length === 0) {
        emit({
          type: 'answer-error',
          requestId: id,
          message: 'Nothing to summarize yet. Start listening or ask something first.',
        });
        return null;
      }
      return {
        provider: this.deps.getProvider(),
        system: SUMMARY_SYSTEM_PROMPT,
        history: [],
        user: buildSummaryContent({ transcript, answers: this.answers }),
        onComplete: (result) =>
          this.deps.onAnswer?.({ kind: 'summary', question: SUMMARY_QUESTION, answer: result.text }),
      };
    });
  }

  private async run(prepare: (ctx: { id: number; stillCurrent(): boolean }) => Promise<Prepared | null>): Promise<void> {
    this.cancel();
    const request: ActiveRequest = { id: ++this.nextId, controller: new AbortController() };
    this.active = request;
    const { id, controller } = request;
    const stillCurrent = () => this.active === request && !controller.signal.aborted;
    const { emit } = this.deps;

    try {
      const prepared = await prepare({ id, stillCurrent });
      if (!prepared) return;

      const result = await prepared.provider.run({
        system: prepared.system,
        history: prepared.history,
        user: prepared.user,
        effort: this.deps.getSettings().effort,
        signal: controller.signal,
        onText: (text) => {
          if (stillCurrent()) emit({ type: 'answer-delta', requestId: id, text });
        },
      });
      if (!stillCurrent()) throw abortError();

      if (result.outcome === 'refused') {
        const category = result.refusalCategory;
        emit({
          type: 'answer-refused',
          requestId: id,
          message: `${PROVIDER_NAMES[prepared.provider.id]} declined to answer this${category ? ` (${category})` : ''}. Try rephrasing, or press Ctrl+Alt+R to start over.`,
        });
        return;
      }

      prepared.onComplete(result);
      emit({ type: 'answer-done', requestId: id, stopReason: result.stopReason, model: result.model, usage: result.usage });
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        emit({ type: 'answer-cancelled', requestId: id });
      } else {
        this.deps.log?.('request failed', err instanceof Error ? `${err.name}: ${err.message}` : err);
        emit({ type: 'answer-error', requestId: id, message: describeError(err) });
      }
    } finally {
      if (this.active === request) this.active = null;
    }
  }
}
