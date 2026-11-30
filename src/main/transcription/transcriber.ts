import {
  effectiveTranscriptionModel,
  TRANSCRIPTION_MODELS,
  whisperLanguage,
  type TranscriptionLanguage,
  type AudioChunk,
  type AudioSource,
  type TranscriberStatus,
  type TranscriptionModel,
} from '../../shared/types';
import type { WorkerRequest, WorkerResponse } from './engine';

/** The parts of Electron's UtilityProcess we use. */
export interface WorkerHandle {
  postMessage(message: WorkerRequest): void;
  on(event: 'message', listener: (message: WorkerResponse) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  kill(): void;
}

interface Pending {
  resolve(): void;
  reject(err: Error): void;
}

/**
 * Main-process side of transcription. Owns the worker, keeps the audio queue,
 * sends one chunk at a time, and drops the oldest audio if it falls behind
 * (live captions matter more than old ones).
 */
export class Transcriber {
  private worker: WorkerHandle | null = null;
  private loadedModel: TranscriptionModel | null = null;
  private loadingModel: TranscriptionModel | null = null;
  private waiters: Pending[] = [];
  private queue: Array<{ id: number; chunk: AudioChunk }> = [];
  private inFlight: { id: number; chunk: AudioChunk } | null = null;
  private nextId = 1;
  private state: TranscriberStatus = { status: 'idle' };

  constructor(
    private readonly opts: {
      spawn(): WorkerHandle;
      cacheDir: string;
      getModel(): TranscriptionModel;
      getLanguage?(): TranscriptionLanguage;
      onStatus(status: TranscriberStatus): void;
      onText(source: AudioSource, text: string, startedAt: number): void;
      onDropped(count: number): void;
      maxPending?: number;
    },
  ) {}

  get status(): TranscriberStatus {
    return this.state;
  }

  /** The model actually used: an English-only setting is swapped for a multilingual one when the language isn't English. */
  private wantedModel(): TranscriptionModel {
    return effectiveTranscriptionModel(this.opts.getModel(), this.opts.getLanguage?.() ?? 'english');
  }

  prepare(): Promise<void> {
    const model = this.wantedModel();
    if (this.worker && this.loadedModel === model && !this.loadingModel) return Promise.resolve();
    const promise = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
    if (this.loadingModel !== model) this.load(model);
    return promise;
  }

  push(chunk: AudioChunk): void {
    this.queue.push({ id: this.nextId++, chunk });
    const max = this.opts.maxPending ?? 6;
    while (this.queue.length > max) {
      this.queue.shift();
      this.opts.onDropped(1);
    }
    if (!this.ready) void this.prepare().catch(() => {});
    this.pump();
  }

  stop(): void {
    this.queue = [];
    this.inFlight = null;
    const worker = this.worker;
    this.worker = null;
    this.loadedModel = null;
    this.loadingModel = null;
    worker?.kill();
    this.fail(new Error('Transcription stopped.'));
    this.setStatus({ status: 'idle' });
  }

  private get ready(): boolean {
    return !!this.worker && this.loadedModel === this.wantedModel() && !this.loadingModel;
  }

  private load(model: TranscriptionModel): void {
    const worker = this.ensureWorker();
    this.loadingModel = model;
    this.setStatus({ status: 'loading', progress: 0 });
    worker.postMessage({ type: 'load', model: TRANSCRIPTION_MODELS[model].id, cacheDir: this.opts.cacheDir });
  }

  private ensureWorker(): WorkerHandle {
    if (this.worker) return this.worker;
    const worker = this.opts.spawn();
    this.worker = worker;
    worker.on('message', (msg) => {
      if (this.worker === worker) this.onMessage(msg);
    });
    worker.on('exit', (code) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.loadedModel = null;
      this.loadingModel = null;
      if (this.inFlight) this.queue.unshift(this.inFlight);
      this.inFlight = null;
      const message = `The speech engine stopped unexpectedly (code ${code}). It will restart when audio arrives.`;
      this.setStatus({ status: 'error', message });
      this.fail(new Error(message));
    });
    return worker;
  }

  private onMessage(msg: WorkerResponse): void {
    switch (msg.type) {
      case 'progress':
        this.setStatus({ status: 'loading', progress: msg.progress });
        return;
      case 'ready':
        this.loadedModel = this.loadingModel ?? this.loadedModel;
        this.loadingModel = null;
        this.setStatus({ status: 'ready' });
        this.waiters.splice(0).forEach((w) => w.resolve());
        this.pump();
        return;
      case 'load-error': {
        this.loadingModel = null;
        const message = `Couldn't load the speech model: ${msg.message}`;
        this.setStatus({ status: 'error', message });
        this.fail(new Error(message));
        return;
      }
      case 'result':
      case 'error': {
        const done = this.inFlight;
        if (!done || done.id !== msg.id) return;
        this.inFlight = null;
        if (msg.type === 'result' && msg.text) this.opts.onText(done.chunk.source, msg.text, done.chunk.startedAt);
        this.pump();
        return;
      }
    }
  }

  private pump(): void {
    if (this.inFlight || !this.ready || !this.worker) return;
    const next = this.queue.shift();
    if (!next) return;
    this.inFlight = next;
    const language = whisperLanguage(this.opts.getLanguage?.() ?? 'english', this.wantedModel());
    this.worker.postMessage({ type: 'transcribe', id: next.id, samples: next.chunk.samples, ...(language ? { language } : {}) });
  }

  private fail(err: Error): void {
    this.waiters.splice(0).forEach((w) => w.reject(err));
  }

  private setStatus(status: TranscriberStatus): void {
    this.state = status;
    this.opts.onStatus(status);
  }
}
