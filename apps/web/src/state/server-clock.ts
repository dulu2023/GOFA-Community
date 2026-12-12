export class ServerClock {
  private offsetMs = 0;

  public constructor(private readonly localNow: () => number = Date.now) {}

  public observe(headers: Headers): void {
    const value = headers.get("Date");
    if (!value) return;
    const serverTime = Date.parse(value);
    if (!Number.isFinite(serverTime)) return;
    this.offsetMs = serverTime - this.localNow();
  }

  public now(): number {
    return this.localNow() + this.offsetMs;
  }
}
