import type { TinyAsrLanguage } from "@client/services/tinyasr-config";
import { createTinyAsrEngine, type TinyAsrEngine } from "@client/services/tinyasr-engine";

export type TinyAsrWorkerRequest =
  | { id: number; pcm: Float32Array; type: "transcribe" }
  | { id: number; type: "stream-start" }
  | { id: number; pcm: Float32Array; type: "stream-chunk" }
  | { id: number; type: "stream-finish" }
  | { id: number; type: "stream-cancel" };

export interface TinyAsrWorkerPartialMessage {
  id: number;
  language: TinyAsrLanguage;
  partial: string;
  type: "partial";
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

export type TinyAsrWorkerResponse =
  | TinyAsrWorkerErrorMessage
  | TinyAsrWorkerPartialMessage
  | TinyAsrWorkerSuccessMessage;

export interface TinyAsrWorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<TinyAsrWorkerRequest>) => void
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

function postWorkerError(
  scope: TinyAsrWorkerScope,
  id: number,
  error: unknown
): void {
  const message = error instanceof Error ? error.message : "Could not transcribe speech";
  scope.postMessage({
    code: classifyWorkerError(error),
    error: message,
    id,
    type: "error",
  });
}

export function bindTinyAsrWorker(
  scope: TinyAsrWorkerScope,
  createEngine: () => TinyAsrEngine = () => createTinyAsrEngine()
): void {
  const engine = createEngine();
  const canceledStreams = new Set<number>();
  let streamFailedId: number | null = null;
  let queue: Promise<void> = Promise.resolve();

  function enqueue(task: () => Promise<void>): void {
    queue = queue.then(task, task);
  }

  async function handleRequest(request: TinyAsrWorkerRequest): Promise<void> {
    if (request.type === "transcribe") {
      try {
        const result = await engine.transcribe(request.pcm);
        scope.postMessage({
          id: request.id,
          language: result.language,
          transcript: result.transcript,
          type: "result",
        });
      } catch (error) {
        postWorkerError(scope, request.id, error);
      }
      return;
    }

    if (request.type === "stream-cancel") {
      canceledStreams.add(request.id);
      engine.cancelStream();
      return;
    }

    if (canceledStreams.has(request.id) || streamFailedId === request.id) {
      return;
    }

    try {
      if (request.type === "stream-start") {
        await engine.startStream();
        return;
      }
      if (request.type === "stream-chunk") {
        const update = await engine.pushStream(request.pcm);
        if (!canceledStreams.has(request.id)) {
          scope.postMessage({
            id: request.id,
            language: update.language,
            partial: update.partial,
            type: "partial",
          });
        }
        return;
      }
      const result = await engine.finishStream();
      if (!canceledStreams.has(request.id)) {
        scope.postMessage({
          id: request.id,
          language: result.language,
          transcript: result.transcript,
          type: "result",
        });
      }
    } catch (error) {
      streamFailedId = request.id;
      engine.cancelStream();
      postWorkerError(scope, request.id, error);
    }
  }

  scope.addEventListener("message", (event) => {
    const request = event.data;
    if (
      !request ||
      ![
        "transcribe",
        "stream-start",
        "stream-chunk",
        "stream-finish",
        "stream-cancel",
      ].includes(request.type)
    ) {
      return;
    }

    if (request.type === "stream-cancel") {
      canceledStreams.add(request.id);
    }
    enqueue(() => handleRequest(request));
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
