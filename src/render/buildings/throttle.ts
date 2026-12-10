/**
 * A queue of side jobs run at most `perFrame` a frame (5.0 Phase 5): work that follows a collapse
 * in other systems (clearing town trees round a ruin) is spread over frames, so a burst of
 * collapses (a barrage, the `?bruins=` debug flag) cannot stall one frame.
 */
export class Throttle<T> {
  private readonly queue: T[] = [];
  private head = 0;

  constructor(private readonly perFrame: number, private readonly job: (item: T) => void) {}

  push(item: T): void {
    this.queue.push(item);
  }

  get pending(): number {
    return this.queue.length - this.head;
  }

  /** Run up to perFrame queued jobs. */
  run(): void {
    const end = Math.min(this.queue.length, this.head + this.perFrame);
    while (this.head < end) this.job(this.queue[this.head++]);
    if (this.head === this.queue.length) {
      this.queue.length = 0;
      this.head = 0;
    }
  }
}
