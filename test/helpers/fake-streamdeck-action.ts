export class FakeStreamDeckAction<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: string = "fake-key";
  readonly manifestId: string = "fake";
  readonly device: { type: number } = { type: 7 };
  readonly coordinates = { column: 0, row: 0 };
  readonly calls: Array<{ method: string; value?: unknown }> = [];
  constructor(
    private settings: T,
    private readonly kind: "key" | "dial" = "key",
  ) {}
  currentSettings(): T {
    return this.settings;
  }
  get controllerType(): string {
    return this.kind === "dial" ? "Encoder" : "Keypad";
  }
  isKey(): boolean {
    return this.kind === "key";
  }
  isDial(): boolean {
    return this.kind === "dial";
  }
  isNeoInfobar(): boolean {
    return false;
  }
  async getSettings(): Promise<T> {
    this.calls.push({ method: "getSettings" });
    return this.settings;
  }
  async setSettings(value: T): Promise<void> {
    this.settings = value;
    this.calls.push({ method: "setSettings", value });
  }
  async setImage(value: string): Promise<void> {
    this.calls.push({ method: "setImage", value });
  }
  async setTitle(value: string): Promise<void> {
    this.calls.push({ method: "setTitle", value });
  }
  async setFeedback(value: unknown): Promise<void> {
    this.calls.push({ method: "setFeedback", value });
  }
  async setFeedbackLayout(value: string): Promise<void> {
    this.calls.push({ method: "setFeedbackLayout", value });
  }
  async showOk(): Promise<void> {
    this.calls.push({ method: "showOk" });
  }
  async showAlert(): Promise<void> {
    this.calls.push({ method: "showAlert" });
  }
}

export const keyEvent = <T extends Record<string, unknown>>(
  action: FakeStreamDeckAction<T>,
) => ({ action, payload: { settings: action.currentSettings() } });
export const keyDown = keyEvent;
export const keyUp = keyEvent;
export const willAppear = keyEvent;
