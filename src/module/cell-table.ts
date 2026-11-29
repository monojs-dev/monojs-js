import { ModuleCellEntry } from "../types";

export class ModuleCellTable {
  cells: ModuleCellEntry[] = [];
  byName: Map<string, number> = new Map();

  allocImport(name: string): number {
    const existing = this.byName.get(name);
    if (existing !== undefined) return existing;
    const idx = this.cells.length;
    this.cells.push({ name, kind: 'import', mutable: false });
    this.byName.set(name, idx);
    return idx;
  }

  allocLocal(name: string, mutable: boolean): number {
    const existing = this.byName.get(name);
    if (existing !== undefined) return existing;
    const idx = this.cells.length;
    this.cells.push({ name, kind: 'local', mutable });
    this.byName.set(name, idx);
    return idx;
  }

  getIndex(name: string): number | undefined {
    return this.byName.get(name);
  }

  getEntry(name: string): ModuleCellEntry | undefined {
    const idx = this.byName.get(name);
    return idx !== undefined ? this.cells[idx] : undefined;
  }

  count(): number {
    return this.cells.length;
  }
}