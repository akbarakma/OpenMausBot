// The composer mic through the server's Wispr Free relay (server/personal-dictation.ts), streamed the way Orebyte
// streams: 16 kHz mono 16-bit PCM leaves as it is recorded, so the text arrives about half a second after stop.
// It speaks the same contract as window.ogb's speech bridge, for the composer only; calls keep their own bridges.
import { useEffect, useSyncExternalStore } from "react";
import { api } from "@/state/api";
import type { SpeechBridge } from "./fish-speech";
import { t } from "./i18n";

const PATH = "/api/personal/dictation";
const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 1024;
/** The server waits up to 60 s for Wispr's live answer, then up to 120 s for its file route. */
const ANSWER_MS = 190_000;

type Line = Parameters<Parameters<SpeechBridge["onSpeechTranscript"]>[0]>[0];
type End = Parameters<Parameters<SpeechBridge["onSpeechEnd"]>[0]>[0];
type Mic = { stream: MediaStream; context: AudioContext; source: MediaStreamAudioSourceNode; processor: ScriptProcessorNode };

let available = false;
let asked = false;
const availabilityListeners = new Set<() => void>();

function subscribe(listener: () => void) {
  availabilityListeners.add(listener);
  return () => availabilityListeners.delete(listener);
}

function askOnce() {
  if (asked) return;
  asked = true;
  void api<{ available?: boolean }>(PATH).then((body) => body.available === true, () => false).then((on) => {
    available = on;
    for (const notify of availabilityListeners) notify();
  });
}

/** Whether this page's remote server relays dictation to Wispr Free. False until it answers, on a server without the
 * route, and in a window on this computer's own server, which keeps upstream's dictation. */
export function useWisprDictation(remote: boolean): boolean {
  const on = useSyncExternalStore(subscribe, () => available, () => false);
  useEffect(() => {
    if (remote) askOnce();
  }, [remote]);
  return remote && on;
}

export const dictationUrl = (location: Pick<Location, "protocol" | "host"> = window.location): string =>
  `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${PATH}`;

export function pcm16(frame: Float32Array): ArrayBuffer {
  const out = new DataView(new ArrayBuffer(frame.length * 2));
  frame.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    out.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return out.buffer;
}

const transcriptListeners = new Set<(line: Line) => void>();
const endListeners = new Set<(info: End) => void>();
const emitTranscript = (line: Line) => Array.from(transcriptListeners).forEach((fn) => fn(line));
const emitEnd = (info: End) => Array.from(endListeners).forEach((fn) => fn(info));

// Every start and stop bumps this, so a late mic grant or answer can never speak for the next recording.
let generation = 0;
let socket: WebSocket | null = null;
let mic: Mic | null = null;
let answerTimer: ReturnType<typeof setTimeout> | undefined;
let finishCurrent: (() => void) | null = null;

function release(open: Mic) {
  open.processor.onaudioprocess = null;
  open.source.disconnect();
  open.processor.disconnect();
  for (const track of open.stream.getTracks()) track.stop();
  void open.context.close().catch(() => {});
}

function releaseMic() {
  if (mic) release(mic);
  mic = null;
}

function teardown() {
  generation += 1;
  clearTimeout(answerTimer);
  finishCurrent = null;
  releaseMic();
  const open = socket;
  socket = null;
  if (open) {
    open.onmessage = open.onclose = open.onerror = null;
    open.close();
  }
}

function end(gen: number, info: End) {
  if (gen !== generation) return;
  teardown();
  emitEnd(info);
}

const failed = (message: string): End => ({ code: 1, reason: "transcribe-failed", message });

function answer(gen: number, data: unknown) {
  let parsed: unknown;
  try { parsed = typeof data === "string" ? JSON.parse(data) : null; } catch { parsed = null; }
  const body = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  if (body.type === "transcript" && typeof body.text === "string") {
    if (gen !== generation) return;
    if (body.text.trim()) emitTranscript({ partial: false, text: body.text });
    return end(gen, { code: 0, reason: "completed" });
  }
  if (body.type === "error") return end(gen, failed(typeof body.message === "string" && body.message.trim() ? body.message : t("composer.dictation.serverFailed")));
  end(gen, failed(t("composer.dictation.serverFailed")));
}

function micFailure(error: unknown): End {
  const name = (error as { name?: string } | null)?.name;
  if (name === "NotAllowedError") return { code: 1, reason: "microphone-blocked", message: t("call.live.micBlocked") };
  if (name === "NotFoundError") return { code: 1, reason: "microphone-missing", message: t("call.live.micMissing") };
  return { code: 1, reason: "microphone-failed" };
}

export const wisprSpeech: SpeechBridge = {
  async speechStart() {
    teardown();
    const gen = generation;
    const ws = new WebSocket(dictationUrl());
    ws.binaryType = "arraybuffer";
    socket = ws;
    const waiting: Array<ArrayBuffer | string> = [];
    const send = (message: ArrayBuffer | string) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(message);
      else if (ws.readyState === WebSocket.CONNECTING) waiting.push(message);
    };
    ws.onopen = () => { for (const message of waiting.splice(0)) ws.send(message); };
    ws.onmessage = (event) => answer(gen, event.data);
    ws.onclose = () => end(gen, failed(t("composer.dictation.serverFailed")));
    let stopped = false;
    finishCurrent = () => {
      stopped = true;
      finishCurrent = null;
      releaseMic();
      send(JSON.stringify({ type: "stop" }));
      answerTimer = setTimeout(() => end(gen, failed(t("composer.dictation.serverFailed"))), ANSWER_MS);
    };
    let stream: MediaStream | undefined;
    let opened: Mic;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const context = new AudioContext({ sampleRate: SAMPLE_RATE });
      opened = { stream, context, source: context.createMediaStreamSource(stream), processor: context.createScriptProcessor(FRAME_SAMPLES, 1, 1) };
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      return end(gen, micFailure(error));
    }
    // Stopped or replaced while the mic permission was still open: nothing was said, so record nothing.
    if (stopped || gen !== generation) return release(opened);
    mic = opened;
    opened.processor.onaudioprocess = (event) => {
      if (gen === generation && !stopped) send(pcm16(event.inputBuffer.getChannelData(0)));
    };
    opened.source.connect(opened.processor);
    opened.processor.connect(opened.context.destination);
    void opened.context.resume().catch(() => {});
  },
  async speechStop() {
    teardown();
  },
  async speechFinish() {
    finishCurrent?.();
  },
  onSpeechTranscript(cb) {
    transcriptListeners.add(cb);
    return () => transcriptListeners.delete(cb);
  },
  onSpeechEnd(cb) {
    endListeners.add(cb);
    return () => endListeners.delete(cb);
  },
};
