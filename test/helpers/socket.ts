/** A connection for tests, open from the next moment on. What is said on it is up to the test. */
export class FakeSocket extends EventTarget {
  readonly sent: string[] = [];
  isClosed = false;

  constructor(opens = true) {
    super();
    if (opens) setImmediate(() => this.dispatchEvent(new Event("open")));
  }

  say(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.isClosed = true;
  }

  asWebSocket() {
    return this as unknown as WebSocket;
  }
}
