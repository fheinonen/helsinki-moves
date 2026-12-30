import type { TinyAsrLanguage } from "@client/services/tinyasr-config";
import { createTinyAsrEngine, type TinyAsrEngine } from "@client/services/tinyasr-engine";

export interface TinyAsrWorkerTranscribeRequest {
  id: number;
  pcm: Float32Array;
  type: "transcribe";
}

export interface TinyAsrWorkerSuccessMessage {
  id: number;
  language: TinyAsrLanguage;
  transcript: string;
  type: "result";
}

export interface TinyAsrWorkerErrorMessage {
  code: "failed" | "unavailable";
  error: string;
  id: number;
  type: "error";
}

export type TinyAsrWorkerResponse = TinyAsrWorkerErrorMessage | TinyAsrWorkerSuccessMessage;

export interface TinyAsrWorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<TinyAsrWorkerTranscribeRequest>) => void
  ): void;
  postMessage(message: TinyAsrWorkerResponse): void;
}

function classifyWorkerError(error: unknown): "failed" | "unavailable" {
  const message = String(error instanceof Error ? error.message : error).toLowerCase();
  if (
    message.includes("webassembly") ||
    message.includes("gzip decompression is unavailable")
  ) {
    return "unavailable";
  }
  return "failed";
}

export function bindTinyAsrWorker(
  scope: TinyAsrWorkerScope,
  createEngine: () => TinyAsrEngine = () => createTinyAsrEngine()
): void {
  const engine = createEngine();

  scope.addEventListener("message", (event) => {
    const request = event.data;
    if (request?.type !== "transcribe") {
      return;
    }

    void engine
      .transcribe(request.pcm)
      .then((result) => {
        scope.postMessage({
          id: request.id,
          language: result.language,
          transcript: result.transcript,
          type: "result",
        });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Could not transcribe speech";
        scope.postMessage({
          code: classifyWorkerError(error),
          error: message,
          id: request.id,
          type: "error",
        });
      });
  });
}

const workerGlobal = globalThis as unknown as TinyAsrWorkerScope & { window?: unknown };
if (
  typeof workerGlobal.window === "undefined" &&
  typeof workerGlobal.addEventListener === "function" &&
  typeof workerGlobal.postMessage === "function"
) {
  bindTinyAsrWorker(workerGlobal);
}
