/** Injectable time source so tests, the simulator and the Demo Studio can time-travel. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export class FakeClock implements Clock {
  private t: number;
  constructor(start: Date | string | number) {
    this.t = new Date(start).getTime();
  }
  now(): Date {
    return new Date(this.t);
  }
  set(to: Date | string | number): void {
    this.t = new Date(to).getTime();
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

/**
 * Runs in real time from a chosen start, plus any time-travel offset (Demo Studio).
 */
export class DemoClock implements Clock {
  private readonly realStart = Date.now();
  private offset = 0;
  constructor(private readonly start: Date) {}
  now(): Date {
    return new Date(this.start.getTime() + (Date.now() - this.realStart) + this.offset);
  }
  advance(ms: number): void {
    this.offset += ms;
  }
  travelTo(target: Date): void {
    const delta = target.getTime() - this.now().getTime();
    if (delta > 0) this.offset += delta;
  }
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
