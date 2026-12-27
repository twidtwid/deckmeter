export interface ContextSnapshot {
  cached?: boolean;
  threadId: string;
  usedTokens?: number;
  maxTokens?: number;
  remainingPercent: number;
  observedAt: number;
}
