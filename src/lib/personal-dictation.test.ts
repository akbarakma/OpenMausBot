// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dictationUrl, pcm16, wisprSpeech } from "./personal-dictation";

class FakeSocket {
  static last: FakeSocket;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  sent: Array<ArrayBuffer | string> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.last = this; }
  send(message: ArrayBuffer | string) {
    if (this.readyState !== FakeSocket.OPEN) throw new Error("not open");
    this.sent.push(message);
  }
  close() { this.readyState = 3; }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
}

let processor: { onaudioprocess: ((event: { inputBuffer: { getChannelData(): Float32Array } }) => void) | null };
const tracks = [{ stop: vi.fn() }];

beforeEach(() => {
  processor = { onaudioprocess: null };
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("AudioContext", class {
    destination = {};
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return Object.assign(processor, { connect() {}, disconnect() {} }); }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => tracks }) } });
});
afterEach(async () => {
  await wisprSpeech.speechStop();
  vi.unstubAllGlobals();
});

const hear = (samples: number[]) => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(samples) } });

it("turns float samples into little-endian 16-bit PCM, clamped", () => {
  expect([...new Int16Array(pcm16(new Float32Array([0, 1, -1, 2, -0.5])))]).toEqual([0, 32767, -32768, 32767, -16384]);
});

it("opens the socket on this page's own host", () => {
  expect(dictationUrl({ protocol: "https:", host: "bb-1.example:443" })).toBe("wss://bb-1.example:443/api/personal/dictation");
  expect(dictationUrl({ protocol: "http:", host: "127.0.0.1:5199" })).toBe("ws://127.0.0.1:5199/api/personal/dictation");
});

it("streams audio as it is heard, sends stop on finish, and hands the answer to the composer", async () => {
  const lines: unknown[] = [];
  const ends: unknown[] = [];
  const offLine = wisprSpeech.onSpeechTranscript((line) => lines.push(line));
  const offEnd = wisprSpeech.onSpeechEnd((info) => ends.push(info));
  await wisprSpeech.speechStart();
  const socket = FakeSocket.last;
  hear([0.5]);
  socket.open();
  hear([-0.5]);
  expect(socket.sent.map((message) => [...new Int16Array(message as ArrayBuffer)])).toEqual([[16383], [-16384]]);

  await wisprSpeech.speechFinish?.();
  expect(socket.sent.at(-1)).toBe('{"type":"stop"}');
  expect(tracks[0]!.stop).toHaveBeenCalled();
  hear([0.5]);
  expect(socket.sent).toHaveLength(3);

  socket.onmessage?.({ data: '{"type":"transcript","text":"ask claude"}' });
  expect(lines).toEqual([{ partial: false, text: "ask claude" }]);
  expect(ends).toEqual([{ code: 0, reason: "completed" }]);
  offLine();
  offEnd();
});

it("ends with the server's words when it refuses", async () => {
  const ends: unknown[] = [];
  const off = wisprSpeech.onSpeechEnd((info) => ends.push(info));
  await wisprSpeech.speechStart();
  FakeSocket.last.open();
  FakeSocket.last.onmessage?.({ data: '{"type":"error","code":"quota_exceeded","message":"Every account is at its weekly limit"}' });
  expect(ends).toEqual([{ code: 1, reason: "transcribe-failed", message: "Every account is at its weekly limit" }]);
  off();
});
