import type { ClientErrorPayload } from "@shared/contracts/client-error-contract";

interface ClientErrorWindowTarget {
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(type: "unhandledrejection", listener: (event: PromiseRejectionEvent) => void): void;
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: "unhandledrejection", listener: (event: PromiseRejectionEvent) => void): void;
}

export interface InstallClientErrorReporterOptions {
  endpoint?: string;
  fetchImpl?: typeof fetch;
  sendBeacon?: (url: string, data: BodyInit) => boolean;
  windowRef: ClientErrorWindowTarget;
}

const DEFAULT_ENDPOINT = "/api/v1/client-error";

function readRejectionMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) {
    return reason.message.trim();
  }
  const text = String(reason ?? "").trim();
  return text || "Unhandled promise rejection";
}

function readRejectionStack(reason: unknown): string | undefined {
  return reason instanceof Error && reason.stack ? reason.stack : undefined;
}

function postClientError(
  payload: ClientErrorPayload,
  endpoint: string,
  sendBeacon: ((url: string, data: BodyInit) => boolean) | undefined,
  fetchImpl: typeof fetch | undefined,
): void {
  const body = JSON.stringify(payload);
  if (sendBeacon) {
    try {
      const blob = new Blob([body], { type: "application/json" });
      if (sendBeacon(endpoint, blob)) {
        return;
      }
    } catch {
      // Fall through to fetch.
    }
  }
  if (!fetchImpl) {
    return;
  }
  void fetchImpl(endpoint, {
    body,
    headers: { "content-type": "application/json" },
    keepalive: true,
    method: "POST",
  }).catch(() => undefined);
}

export function installClientErrorReporter(options: InstallClientErrorReporterOptions): () => void {
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const { fetchImpl, sendBeacon, windowRef } = options;

  const onError = (event: ErrorEvent) => {
    const message = String(event.message || event.error?.message || "").trim();
    if (!message) {
      return;
    }
    postClientError(
      {
        context: {
          colno: event.colno || undefined,
          filename: event.filename || undefined,
          lineno: event.lineno || undefined,
          source: "window.error",
          stack: event.error instanceof Error ? event.error.stack : undefined,
        },
        message,
        type: "error",
      },
      endpoint,
      sendBeacon,
      fetchImpl,
    );
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    postClientError(
      {
        context: {
          source: "window.unhandledrejection",
          stack: readRejectionStack(event.reason),
        },
        message: readRejectionMessage(event.reason),
        type: "error",
      },
      endpoint,
      sendBeacon,
      fetchImpl,
    );
  };

  windowRef.addEventListener("error", onError);
  windowRef.addEventListener("unhandledrejection", onUnhandledRejection);

  return () => {
    windowRef.removeEventListener("error", onError);
    windowRef.removeEventListener("unhandledrejection", onUnhandledRejection);
  };
}
