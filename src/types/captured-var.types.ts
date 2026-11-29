export interface CapturedVar {
  name: string;
  localReg?: number;
  mutable: boolean;
  /** Set once the capture has been bound in this scope (init-once guard). */
  initialized?: boolean;
  parentIndex: number;
  localIndex: number;
  isThis?: boolean;
}
