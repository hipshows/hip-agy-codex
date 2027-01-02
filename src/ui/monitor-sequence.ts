// 读取按请求顺序更新。会话操作完成时，期间发出的读取也可能仍是旧快照。
export class MonitorSequence {
  private issued = 0;
  private applied = 0;
  private pending = new Set<string>();

  next(): number {
    return ++this.issued;
  }

  accept(seq: number): boolean {
    if (this.busy || seq < this.applied) return false;
    this.applied = seq;
    return true;
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }

  beginAction(id: string): number | null {
    if (this.pending.has(id)) return null;
    this.pending.add(id);
    this.applied = this.next();
    return this.applied;
  }

  finishAction(id: string, seq: number): boolean {
    this.pending.delete(id);
    const useSnapshot = seq === this.applied;
    this.applied = this.next();
    return useSnapshot;
  }
}
