/*
 * In-browser voice recorder for the manual inbox — records the owner's mic live
 * ("like a WhatsApp voice note") and returns a File in a format the WhatsApp
 * Cloud API accepts. Chrome/Android only record audio/webm (which WhatsApp
 * REJECTS), so in that case we decode the Opus audio and re-encode it to mp3
 * client-side (pure JS, no server). Safari (audio/mp4) and Firefox (audio/ogg)
 * are already accepted and pass through untouched.
 *
 * Client-only module (uses MediaRecorder / Web Audio). Import from a "use client"
 * component. The mp3 encoder is loaded lazily so it ships only when needed.
 */

const WA_ACCEPTED = new Set(["audio/ogg", "audio/mp4", "audio/mpeg", "audio/aac", "audio/amr"]);

/** The best WhatsApp-compatible recording mime the browser supports, or "" to
 *  let the browser choose (we transcode the result if it isn't accepted). */
function pickMimeType(): string {
  const MR = typeof window !== "undefined" ? window.MediaRecorder : undefined;
  if (!MR?.isTypeSupported) return "";
  const prefs = [
    "audio/ogg;codecs=opus", // Firefox → accepted as-is
    "audio/mp4", // Safari → accepted as-is
    "audio/webm;codecs=opus", // Chrome/Android → transcoded to mp3 below
    "audio/webm",
  ];
  for (const t of prefs) if (MR.isTypeSupported(t)) return t;
  return "";
}

export type VoiceRecorder = {
  /** Stop recording, release the mic, and resolve a WhatsApp-ready audio File. */
  stop: () => Promise<File>;
  /** Abort without producing a file (release the mic). */
  cancel: () => void;
};

/** Start recording the mic. Throws if permission is denied or unsupported. */
export async function startVoiceRecording(): Promise<VoiceRecorder> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser can't record audio.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = pickMimeType();
  const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  rec.start();

  const release = () => stream.getTracks().forEach((t) => t.stop());

  return {
    stop: () =>
      new Promise<File>((resolve, reject) => {
        rec.onstop = async () => {
          release();
          try {
            const blob = new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" });
            resolve(await toWhatsAppAudioFile(blob));
          } catch (err) {
            reject(err instanceof Error ? err : new Error("Could not process the recording."));
          }
        };
        if (rec.state !== "inactive") rec.stop();
        else rec.onstop?.(new Event("stop"));
      }),
    cancel: () => {
      try {
        if (rec.state !== "inactive") rec.stop();
      } finally {
        release();
      }
    },
  };
}

/** Pass an accepted blob through untouched; transcode anything else (webm) to mp3. */
async function toWhatsAppAudioFile(blob: Blob): Promise<File> {
  const base = (blob.type || "").split(";")[0].trim().toLowerCase();
  if (WA_ACCEPTED.has(base)) {
    const ext = base === "audio/mp4" ? "m4a" : base === "audio/ogg" ? "ogg" : "aud";
    return new File([blob], `voice.${ext}`, { type: base });
  }
  const mp3 = await webmToMp3(blob);
  return new File([mp3], "voice.mp3", { type: "audio/mpeg" });
}

/** Decode any browser recording to PCM and encode a mono mp3 with lamejs. */
async function webmToMp3(blob: Blob): Promise<Blob> {
  const AC: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AC) throw new Error("This browser can't convert the recording.");
  const ctx = new AC();
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    // Downmix to mono (voice notes are mono — smaller and fine for speech).
    const mono = downmixToMono(buf);
    const { Mp3Encoder } = await import("@breezystack/lamejs");
    const enc = new Mp3Encoder(1, buf.sampleRate, 96);
    const pcm = floatToInt16(mono);
    const out: Uint8Array[] = [];
    const BLOCK = 1152; // lamejs frame size
    for (let i = 0; i < pcm.length; i += BLOCK) {
      const chunk = enc.encodeBuffer(pcm.subarray(i, i + BLOCK));
      if (chunk.length) out.push(new Uint8Array(chunk));
    }
    const tail = enc.flush();
    if (tail.length) out.push(new Uint8Array(tail));
    return new Blob(out as BlobPart[], { type: "audio/mpeg" });
  } finally {
    ctx.close().catch(() => {});
  }
}

function downmixToMono(buf: AudioBuffer): Float32Array {
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const len = buf.length;
  const mix = new Float32Array(len);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) mix[i] += data[i] / buf.numberOfChannels;
  }
  return mix;
}

function floatToInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
