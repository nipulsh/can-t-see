import type { AppEvent } from '../../shared/types';

export type AnswerStatus = 'idle' | 'thinking' | 'streaming' | 'done' | 'error' | 'refused' | 'cancelled';

export interface PastAnswer {
  requestId: number;
  question: string;
  text: string;
  auto: boolean;
}

/** How many earlier answers the overlay keeps listed. */
export const MAX_PAST_ANSWERS = 10;

export interface AnswerState {
  requestId: number | null;
  status: AnswerStatus;
  question: string;
  withScreenshot: boolean;
  /** The answer on screen was started automatically because a question was heard. */
  auto: boolean;
  text: string;
  /** Earlier finished answers, newest first. */
  previous: PastAnswer[];
  turns: number;
  error?: string;
  notice?: string;
}

export const initialAnswerState: AnswerState = {
  requestId: null,
  status: 'idle',
  question: '',
  withScreenshot: false,
  auto: false,
  text: '',
  previous: [],
  turns: 0,
};

const LIMIT_NOTICE = 'Started a fresh conversation (turn limit reached).';
const PROVIDER_NOTICE = 'Started a fresh conversation (switched AI provider).';
const CUT_OFF_NOTICE = 'The answer was cut off (it hit the length limit).';

export function isBusy(state: AnswerState): boolean {
  return state.status === 'thinking' || state.status === 'streaming';
}

export function answerReducer(state: AnswerState, event: AppEvent): AnswerState {
  switch (event.type) {
    case 'answer-started': {
      const finished = state.status === 'done' && state.text && state.requestId !== null;
      const previous = finished
        ? [{ requestId: state.requestId!, question: state.question, text: state.text, auto: state.auto }, ...state.previous].slice(0, MAX_PAST_ANSWERS)
        : state.previous;
      return {
        ...state,
        previous,
        auto: event.auto === true,
        requestId: event.requestId,
        status: 'thinking',
        question: event.question,
        withScreenshot: event.withScreenshot,
        text: '',
        error: undefined,
        // Keep the "fresh conversation" notice for the first answer after a reset.
        notice: state.status === 'idle' ? state.notice : undefined,
      };
    }
    case 'conversation-reset':
      if (event.reason === 'limit') return { ...initialAnswerState, notice: LIMIT_NOTICE };
      if (event.reason === 'provider') return { ...initialAnswerState, notice: PROVIDER_NOTICE };
      return initialAnswerState;
    default:
      break;
  }

  if (!('requestId' in event) || event.requestId !== state.requestId) return state;

  switch (event.type) {
    case 'answer-delta':
      return { ...state, status: 'streaming', text: state.text + event.text };
    case 'answer-done':
      return {
        ...state,
        status: 'done',
        turns: state.turns + 1,
        notice: event.stopReason === 'max_tokens' ? CUT_OFF_NOTICE : state.notice,
      };
    case 'answer-error':
      return { ...state, status: 'error', error: event.message };
    case 'answer-refused':
      // A refusal can arrive after partial output; that partial must not be shown as an answer.
      return { ...state, status: 'refused', error: event.message, text: '' };
    case 'answer-cancelled':
      return { ...state, status: 'cancelled' };
    default:
      return state;
  }
}
