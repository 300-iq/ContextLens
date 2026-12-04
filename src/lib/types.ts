import type { ContextSource, OllamaChatPayload } from './context';
import type { ConflictResolution } from './conflicts';

export type ModelIdentity = Readonly<{
  name: string;
  digest: string | null;
  version: string | null;
}>;

export type ContextSnapshot = Readonly<{
  id: string;
  createdAt: string;
  prompt: string;
  sources: readonly ContextSource[];
  request: OllamaChatPayload;
  requestHash: string;
  inputBytes: number;
  maxInputBytes: number;
  model: ModelIdentity;
  conflictResolutions?: readonly ConflictResolution[];
}>;

export type GenerationMetrics = Readonly<{
  promptTokens: number | null;
  outputTokens: number | null;
  totalDurationNs: number | null;
  loadDurationNs: number | null;
  promptEvalDurationNs: number | null;
  evalDurationNs: number | null;
}>;

export type GenerationRun = Readonly<{
  sequence: number;
  id: string;
  createdAt: string;
  snapshot: ContextSnapshot;
  answer: string;
  metrics: GenerationMetrics;
  durationMs: number;
}>;

export type HistoryPage = Readonly<{
  runs: readonly GenerationRun[];
  nextCursor: number | null;
}>;

export type SavedComparison = Readonly<{
  id: string;
  title: string;
  createdAt: string;
  baseline: GenerationRun;
  variation: GenerationRun;
}>;

export type SavedScan = Readonly<{
  id: string;
  title: string;
  createdAt: string;
  baseline: GenerationRun;
  trials: readonly GenerationRun[];
}>;

export type HealthStatus = Readonly<{
  status: 'ready' | 'offline' | 'missing_model' | 'error';
  model: string;
  digest: string | null;
  version: string | null;
  message: string;
}>;

export type ApiErrorBody = Readonly<{
  error: Readonly<{ code: string; message: string }>;
}>;
