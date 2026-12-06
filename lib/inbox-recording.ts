/** Fences late microphone permission against cancel, scope changes and unmount. */
export class InboxRecordingGate {
  private sequence = 0;
  private active: number | null = null;
  begin() {
    if (this.active !== null) return null;
    this.active = ++this.sequence;
    return this.active;
  }
  isCurrent(token: number) { return this.active === token; }
  isLatest(token: number) { return this.sequence === token; }
  finish(token: number) { if (this.active === token) this.active = null; }
  invalidate() { this.active = null; this.sequence++; }
}

export async function acquireInboxRecordingStream<T extends { getTracks(): { stop(): void }[] }>(
  gate: InboxRecordingGate, token: number, acquire: () => Promise<T>
) {
  const stream = await acquire();
  if (gate.isCurrent(token)) return stream;
  stream.getTracks().forEach((track) => track.stop());
  return null;
}

export function releaseInboxRecorder(recorder: Pick<MediaRecorder, "onstop" | "onerror" | "ondataavailable" | "state" | "stop" | "stream"> | null) {
  if (!recorder) return;
  recorder.onstop = null;
  recorder.onerror = null;
  recorder.ondataavailable = null;
  try {
    if (recorder.state !== "inactive") recorder.stop();
  } catch {
    // A device or browser may already be ending the recording.
  } finally {
    recorder.stream.getTracks().forEach(track => track.stop());
  }
}

export type InboxRecordingInterruption = "background" | "microphone";

export function watchInboxRecordingInterruptions(
  page: EventTarget & { visibilityState: DocumentVisibilityState },
  tracks: readonly EventTarget[],
  interrupt: (reason: InboxRecordingInterruption) => void,
) {
  const onHidden = () => { if (page.visibilityState === "hidden") interrupt("background"); };
  const onMicrophone = () => interrupt("microphone");
  page.addEventListener("visibilitychange", onHidden);
  tracks.forEach(track => {
    track.addEventListener("mute", onMicrophone);
    track.addEventListener("ended", onMicrophone);
  });
  return () => {
    page.removeEventListener("visibilitychange", onHidden);
    tracks.forEach(track => {
      track.removeEventListener("mute", onMicrophone);
      track.removeEventListener("ended", onMicrophone);
    });
  };
}

export function inboxMicrophoneError(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Permita o uso do microfone nas configurações do site e tente novamente.";
  }
  if (name === "NotFoundError") return "Nenhum microfone encontrado. Conecte um microfone ou anexe um áudio.";
  if (name === "NotReadableError") return "O microfone está indisponível. Feche outros aplicativos que o estejam usando e tente novamente.";
  return "Não foi possível iniciar a gravação. Tente novamente ou anexe um áudio.";
}
