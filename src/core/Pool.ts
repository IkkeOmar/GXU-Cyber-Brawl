/**
 * Pre-allocated generic ObjectPool<T> designed for zero per-frame heap allocations
 * in the fixed-60Hz combat simulation loop.
 */
export interface PoolStats {
  active: number;
  capacity: number;
  free: number;
}

export class ObjectPool<T> {
  public readonly active: T[] = [];
  private readonly free: T[] = [];
  private readonly factory: () => T;
  private readonly resetFn: (item: T) => void;
  private readonly maxCapacity: number;

  constructor(
    initialCapacity: number,
    factory: () => T,
    reset: (item: T) => void,
    maxCapacity = initialCapacity * 2
  ) {
    this.factory = factory;
    this.resetFn = reset;
    this.maxCapacity = Math.max(initialCapacity, maxCapacity);

    for (let i = 0; i < initialCapacity; i++) {
      const item = this.factory();
      this.resetFn(item);
      this.free.push(item);
    }
  }

  /**
   * Acquires a reset instance from the pre-allocated free stack without heap allocation.
   * If the free stack is empty, grows up to maxCapacity or recycles the oldest active item.
   */
  public acquire(): T {
    let item = this.free.pop();
    if (!item) {
      if (this.active.length < this.maxCapacity) {
        item = this.factory();
      } else {
        // Recycle oldest active item in-place to stay bounded without failing
        item = this.active.shift()!;
      }
    }
    this.resetFn(item);
    this.active.push(item);
    return item;
  }

  /**
   * Releases the active item at `index` in O(1) using swap-and-pop.
   */
  public releaseAt(index: number): void {
    const lastIdx = this.active.length - 1;
    if (index < 0 || index > lastIdx) return;

    const item = this.active[index];
    if (index !== lastIdx) {
      this.active[index] = this.active[lastIdx];
    }
    this.active.pop();
    this.resetFn(item);
    this.free.push(item);
  }

  /**
   * Releases a specific item reference from the active list.
   */
  public release(item: T): boolean {
    const idx = this.active.indexOf(item);
    if (idx === -1) return false;
    this.releaseAt(idx);
    return true;
  }

  /**
   * Releases all active items back into the free stack without reallocating arrays.
   */
  public releaseAll(): void {
    while (this.active.length > 0) {
      const item = this.active.pop()!;
      this.resetFn(item);
      this.free.push(item);
    }
  }

  public get count(): number {
    return this.active.length;
  }

  public get capacity(): number {
    return this.active.length + this.free.length;
  }

  public getStats(): PoolStats {
    return {
      active: this.active.length,
      capacity: this.active.length + this.free.length,
      free: this.free.length,
    };
  }
}
