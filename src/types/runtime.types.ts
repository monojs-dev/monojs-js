export interface RuntimeOptions {
  allowImportExpressions: boolean;
  maxCallDepth: number;
  maxLoopIterations: number;
  maxExecutionMs?: number;
}
