
export interface SourceMapEntry {
  ip: number;
  kind: 'declaration' | 'call' | 'throw' | 'return';
  name?: string;
  line: number;
  column: number;
}
