// Voice input on the boards (owner-approved fix 2026-12-25): Chrome labels recordings "audio/webm;codecs=opus", and the
// file sent for transcription must still be named .webm. Offline: the download and the transcription service are fakes.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { transcribeAudio } from "./_core/voiceTranscription";

const sentFileName = async (contentType: string): Promise<string> => {
  let name = "";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: FormData }) => {
    if (url === "https://files.example.test/voice.webm") {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": contentType } });
    }
    name = (init!.body!.get("file") as File).name;
    return new Response(JSON.stringify({ text: "hello" }), { status: 200, headers: { "content-type": "application/json" } });
  }));
  const result = await transcribeAudio({ audioUrl: "https://files.example.test/voice.webm" });
  expect(result).toMatchObject({ text: "hello" });
  return name;
};

describe("transcription file name follows the recording's type", () => {
  const before = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-placeholder";
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => { if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before; });

  it("Chrome's labelled recordings (the bug)", async () => {
    expect(await sentFileName("audio/webm;codecs=opus")).toBe("audio.webm");
    expect(await sentFileName("audio/webm; codecs=opus")).toBe("audio.webm");
    expect(await sentFileName("audio/ogg;codecs=opus")).toBe("audio.ogg");
    expect(await sentFileName("audio/mp4;codecs=mp4a.40.2")).toBe("audio.m4a");
  });

  it("plain types are named exactly as before", async () => {
    expect(await sentFileName("audio/webm")).toBe("audio.webm");
    expect(await sentFileName("audio/mpeg")).toBe("audio.mp3");
    expect(await sentFileName("audio/wav")).toBe("audio.wav");
    expect(await sentFileName("audio/mp4")).toBe("audio.m4a");
    expect(await sentFileName("application/octet-stream")).toBe("audio.audio");
  });
});
