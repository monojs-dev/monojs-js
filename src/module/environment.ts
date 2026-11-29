import { CompiledModule } from "../types";
import { Runtime } from "../vm";
import { Cell } from "../vm/cell";
import { ModuleRegistry } from "./registry";

export type ModuleStatus = 'unlinked' | 'linking' | 'linked' | 'evaluating' | 'evaluated';

export class ModuleEnvironment {

  localNameToCellIdx: Map<string, number> = new Map();
  exportMap: Map<string, string> = new Map();
  status: ModuleStatus = 'unlinked';

  main: (...args: any[]) => any;
  cells: Cell[] = [];
  private namespaceCache: Record<string, any> | null = null;

  constructor(
    public readonly compiled: CompiledModule,
    private readonly hostRegistry: ModuleRegistry
  ) {
    this.localNameToCellIdx = new Map(compiled.template.localNameToCellIdx);
    this.exportMap = new Map(compiled.template.exportMap);
  }

  initMain(rt: Runtime) {
    this.main = rt.createFunction({
      template: this.compiled.template.initFunction!,
      closure: [],
      cells: this.cells
    })
  }

  initCells(): void {
    const entries = this.compiled.template.moduleCellEntries!;
    this.cells = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.kind === 'local') {
        this.cells[i] = new Cell(undefined, false, e.mutable);
      }
    }
  }

  resolveExport(name: string): Cell {
    const localName = this.exportMap.get(name);
    if (localName === undefined) {
      throw new Error(`Export '${name}' not found in '${this.compiled.path}'`);
    }
    const idx = this.localNameToCellIdx.get(localName);
    if (idx === undefined) {
      throw new Error(`Internal: local '${localName}' has no cell`);
    }
    const cell = this.cells[idx];
    if (!cell) {
      throw new Error(`Internal: cell for '${localName}' not initialized (idx=${idx})`);
    }
    return cell;
  }

  hasExport(name: string): boolean {
    return this.exportMap.has(name);
  }

  getNamespace(): Record<string, any> {
    if (this.namespaceCache) return this.namespaceCache;

    const ns: Record<string, any> = {};
    for (const [name] of this.exportMap) {
      Object.defineProperty(ns, name, {
        get: () => {
          const cell = this.resolveExport(name);
          if (!cell.initialized) {
            throw new ReferenceError(`Cannot access '${name}' before initialization`);
          }
          return cell.value;
        },
        enumerable: true,
        configurable: false,
      });
    }
    this.namespaceCache = ns;
    return ns;
  }

  markEvaluating(): void { this.status = 'evaluating'; }
  markEvaluated(): void { this.status = 'evaluated'; }
  isEvaluated(): boolean { return this.status === 'evaluated'; }
  isEvaluating(): boolean { return this.status === 'evaluating'; }
}