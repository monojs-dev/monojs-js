export class VersionMismatchError extends Error {
  constructor(
    public readonly field: string,
    public readonly expected: string | number,
    public readonly actual: string | number
  ) {
    super(`Bundle ${field} mismatch: expected ${expected}, received ${actual}`);
    this.name = 'VersionMismatchError';
  }
}
