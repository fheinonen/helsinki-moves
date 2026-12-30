import {
  createTinyAsrEngine,
  type TinyAsrEngine,
  type TinyAsrLanguage,
} from "@client/services/tinyasr-engine";

export type TinyAsrWorkerRequest =
  | { id: number; type: "stream-start" }
  | { id: number; pcm: Float32Array; type: "stream-chunk" }
  | { id: number; type: "stream-finish" }
  | { id: number; type: "stream-cancel" };

export type TinyAsrWorkerResponse =
  | { id: number; language: TinyAsrLanguage; partial: string; type: "partial" }
  | { id: number; language: TinyAsrLanguage; transcript: string; type: "result" }
  | { code: "failed" | "unavailable"; error: string; id: number; type: "error" };

export interface TinyAsrWorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<TinyAsrWorkerRequest>) => void
  ): void;
  postMessage(message: TinyAsrWorkerResponse): void;
}

function classifyError(error: unknown): "failed" | "unavailable" {
  const text = String(error instanceof Error ? error.message : error).toLowerCase();
  return text.includes("webassembly") || text.includes("gzip decompression is unavailable")
    ? "unavailable"
    : "failed";
}

export function bindTinyAsrWorker(
  scope: TinyAsrWorkerScope,
  createEngine: () => TinyAsrEngine = () => createTinyAsrEngine()
): void {
  const engine = createEngine();
  const canceled = new Set<number>();
  let failedId: number | null = null;
  let queue: Promise<void> = Promise.resolve();

  async function handle(req: TinyAsrWorkerRequest): Promise<void> {
    if (req.type === "stream-cancel") {
      engine.cancelStream();
      return;
    }
    if (canceled.has(req.id) || failedId === req.id) return;

    try {
      if (req.type === "stream-start") {
        await engine.startStream();
        return;
      }
      if (req.type === "stream-chunk") {
        const update = await engine.pushStream(req.pcm);
        if (!canceled.has(req.id)) {
          scope.postMessage({ id: req.id, ...update, type: "partial" });
        }
        return;
      }
      const result = await engine.finishStream();
      if (!canceled.has(req.id)) {
        scope.postMessage({ id: req.id, ...result, type: "result" });
      }
    } catch (error) {
      failedId = req.id;
      engine.cancelStream();
      scope.postMessage({
        code: classifyError(error),
        error: error instanceof Error ? error.message : "Could not transcribe speech",
        id: req.id,
        type: "error",
      });
    }
  }

  scope.addEventListener("message", (event) => {
    const req = event.data;
    if (!req || !["stream-start", "stream-chunk", "stream-finish", "stream-cancel"].includes(req.type)) {
      return;
    }
    if (req.type === "stream-cancel") canceled.add(req.id);
    queue = queue.then(() => handle(req), () => handle(req));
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
