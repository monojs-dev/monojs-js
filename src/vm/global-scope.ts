export class GlobalScope {
  values: any[] = []
  names: Map<string, number> = new Map();
  protected = new Set<string>()

  registerProtected(name: string, value: any): number {
    const idx = this.register(name, value);
    this.protected.add(name);
    return idx
  }

  register(name: string, value: any): number {
    let idx = this.names.get(name)
    if (idx) {
      this.values[idx] = value;
      return idx
    }

    idx = this.values.length
    this.values.push(value);
    this.names.set(name, idx);
    return idx;
  }

  isProtected(name: string): boolean {
    return this.protected.has(name)
  }

  getProtectedSlot(name: string): number {
    if (!this.protected.has(name)) {
      return -1;
    }

    return this.names.get(name) ?? -1
  }

  getSlot(name: string): number {
    return this.names.get(name) ?? -1
  }

  has(name: string): boolean {
    return this.names.has(name)
  }
}