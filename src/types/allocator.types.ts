
export type RegisterStatus = 'free' | 'reserved' | 'temp';

export interface RegisterInfo {
  index: number;
  status: RegisterStatus;
  owner?: string;
  isParam?: boolean;
  isConst?: boolean;
  isLocal?: boolean;
  isCaptured?: boolean;
  isUpvalue?: boolean;
  isThis?: boolean;
  isSuper?: boolean;
  isStatic?: boolean;
}

export interface Scope {
  parent: Scope | null;
  depth: number;
  locals: Map<string, RegisterInfo>;
  registerEnd: number;
  registerStart: number;
}
