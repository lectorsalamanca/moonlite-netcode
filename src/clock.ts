/**
 * NTP-style clock sync. The client repeatedly pings; for each round trip it
 * computes an offset estimate and keeps the sample with the lowest RTT (least
 * jitter). The shared "transport time" everyone agrees on is then:
 *
 *     transportTime = performance.now() + offset
 *
 * Audio loops are scheduled against this, so every device plays the same bar at
 * the same wall-clock instant regardless of local clock skew.
 */
export class ClockSync {
  /** estimated (serverTime - localTime) in ms */
  offset = 0;
  /** round-trip time of the best sample we kept */
  bestRtt = Infinity;
  private samples = 0;

  /**
   * Feed one completed round trip.
   * @param t0 local time when ping was sent
   * @param serverTime server clock when it replied
   * @param t1 local time when pong was received
   */
  addSample(t0: number, serverTime: number, t1: number): void {
    const rtt = t1 - t0;
    // assume symmetric latency: server reply was emitted ~ rtt/2 ago
    const estimatedOffset = serverTime - (t0 + rtt / 2);
    this.samples++;
    if (rtt < this.bestRtt) {
      this.bestRtt = rtt;
      this.offset = estimatedOffset;
    } else {
      // gently track drift even on noisier samples once we have a baseline
      this.offset += (estimatedOffset - this.offset) * 0.02;
    }
  }

  get ready(): boolean {
    return this.samples > 0;
  }

  /** Shared transport time in ms, given the local clock reading. */
  now(localTime: number): number {
    return localTime + this.offset;
  }
}
