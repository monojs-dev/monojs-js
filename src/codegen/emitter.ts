import { Opcode } from './opcodes';
import { SourceMapEntry } from '../types';

const COUNT_WORD = 5

export class InstructionEmitter {
  private code: Int32Array;
  private capacity: number;
  private length: number;

  private labels: Map<string, number> = new Map();
  private labelSeq = 0;
  private patches: Map<string, Array<{ ip: number; operandIndex: number; absolute: boolean }>> = new Map();

  private sourceMaps: SourceMapEntry[] = [];

  private feedbackSize = 0

  constructor(initialCapacity: number = 1024) {
    this.capacity = initialCapacity;
    this.code = new Int32Array(initialCapacity * COUNT_WORD);
    this.length = 0;
  }

  emit(op: Opcode, a: number = 0, b: number = 0, c: number = 0, d: number = 0): number {
    this.ensureCapacity(COUNT_WORD);

    const ip = this.currentPosition;

    this.code[this.length++] = op;
    this.code[this.length++] = a;
    this.code[this.length++] = b;
    this.code[this.length++] = c;
    this.code[this.length++] = d;

    return ip;
  }

  allocFeedback() {
    return this.feedbackSize++
  }

  createLabel(name: string): void {
    if (this.labels.has(name)) {
      throw new Error(`Label "${name}" already exists`);
    }
    this.labels.set(name, this.length / COUNT_WORD);
  }

  get currentPosition(): number {
    return this.length / COUNT_WORD;
  }

  patchJump(ip: number, label: string): void {
    this.patchJumpOperand(ip, label, 2);
  }

  emitJump(op: Opcode, label: string, a: number = 0): number {
    const ip = this.emit(op, a, 0, 0);
    this.patchJumpOperand(ip, label, 2);
    return ip;
  }

  patchAbsolute(ip: number, label: string, operandIndex: 1 | 2 | 3 | 4): void {
    if (!this.patches.has(label)) this.patches.set(label, []);
    this.patches.get(label)!.push({ ip, operandIndex, absolute: true });
  }

  patchJumpOperand(ip: number, label: string, operandIndex: 1 | 2 | 3 | 4): void {
    if (!this.patches.has(label)) this.patches.set(label, []);
    this.patches.get(label)!.push({ ip, operandIndex, absolute: false });
  }

  finalize(): Int32Array {
    for (const [label, entries] of this.patches) {
      const targetIp = this.labels.get(label);
      if (targetIp === undefined) throw new Error(`Label "${label}" not found`);
      for (const { ip, operandIndex, absolute } of entries) {
        this.code[ip * COUNT_WORD + operandIndex] = absolute ? targetIp : (targetIp - ip);
      }
    }
    return this.code.slice(0, this.length);
  }

  getCode(): Int32Array {
    return this.code;
  }

  getLength(): number {
    return this.length;
  }

  getInstructionCount(): number {
    return this.length / COUNT_WORD;
  }

  /**
   * Unique label name for compiler-internal jumps.
   *
   * Labels must not be derived from the current instruction count: nested
   * expressions are compiled *after* a label is minted, so the count is the
   * same for the outer and the inner construct (e.g. `a && b && c` — both
   * logical ends got `logical_end_<same>` → "Label already exists").
   */
  nextLabel(prefix: string): string {
    return `${prefix}_${this.labelSeq++}`;
  }

  addSourceMapEntry(kind: SourceMapEntry['kind'], name: string | undefined, line: number, column: number): void {
    const ip = this.currentPosition;
    this.sourceMaps.push({ ip, kind, name, line, column });
  }

  getSourceMap() {
    return this.sourceMaps;
  }

  debug(): string {
    const instructions: string[] = [];
    const count = this.getInstructionCount();

    for (let i = 0; i < count; i++) {
      const offset = i * COUNT_WORD;
      const op = this.code[offset];
      const a = this.code[offset + 1];
      const b = this.code[offset + 2];
      const c = this.code[offset + 3];
      const d = this.code[offset + 4];

      instructions.push(`${i}: ${Opcode[op] || op} ${a}, ${b}, ${c}, ${d}`);
    }

    return instructions.join('\n');
  }

  private ensureCapacity(additionalWords: number): void {
    if (this.length + additionalWords <= this.code.length) {
      return;
    }

    const newCapacity = Math.max(this.capacity * 2, this.length + additionalWords);
    const newCode = new Int32Array(newCapacity);
    newCode.set(this.code.subarray(0, this.length));

    this.code = newCode;
    this.capacity = newCapacity;
  }
}