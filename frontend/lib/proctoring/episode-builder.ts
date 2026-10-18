/**
 * Turns a sampled boolean condition ("no face in this frame", "window not
 * focused") into episodes with a start and an end. Pure and clock-agnostic:
 * callers pass timestamps, so it is deterministic under test.
 *
 * - An episode is confirmed only after the condition held continuously for
 *   `minDurationMs`; it then starts at the moment the condition first held.
 * - A confirmed episode survives inactive gaps shorter than `mergeGapMs`
 *   (detector flicker), so one long absence is one episode, not ten.
 */
export interface EpisodeBuilderOptions {
  minDurationMs: number;
  mergeGapMs?: number;
  onStart: (startMs: number) => void;
  onEnd: (endMs: number) => void;
}

export class EpisodeBuilder {
  private candidateSince: number | null = null;
  private confirmed = false;
  private inactiveSince: number | null = null;
  private lastActive = false;

  constructor(private readonly options: EpisodeBuilderOptions) {}

  get isOpen(): boolean {
    return this.confirmed;
  }

  update(active: boolean, atMs: number): void {
    this.lastActive = active;
    if (active) {
      this.inactiveSince = null;
      if (this.candidateSince === null) this.candidateSince = atMs;
      if (!this.confirmed && atMs - this.candidateSince >= this.options.minDurationMs) {
        this.confirmed = true;
        this.options.onStart(this.candidateSince);
      }
      return;
    }
    if (!this.confirmed) {
      this.candidateSince = null;
      return;
    }
    if (this.inactiveSince === null) this.inactiveSince = atMs;
    if (atMs - this.inactiveSince >= (this.options.mergeGapMs ?? 0)) {
      this.finish(this.inactiveSince);
    }
  }

  /** Re-evaluate the last observed state at a later time (timer-driven conditions). */
  tick(atMs: number): void {
    this.update(this.lastActive, atMs);
  }

  /** Force-close (page hide, unmount, proctor pause). */
  close(atMs: number): void {
    if (this.confirmed) this.finish(this.inactiveSince ?? atMs);
    this.candidateSince = null;
    this.lastActive = false;
  }

  private finish(endMs: number): void {
    this.confirmed = false;
    this.candidateSince = null;
    this.inactiveSince = null;
    this.options.onEnd(endMs);
  }
}
