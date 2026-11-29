export class Cell {
  value: any;
  initialized: boolean;
  mutable: boolean;

  constructor(value?: any, initialized = false, mutable = true) {
    this.value = value;
    this.initialized = initialized;
    this.mutable = mutable;
  }
}

export function makeCell(value: any, initialized = true, mutable = true): Cell {
  return new Cell(value, initialized, mutable);
}