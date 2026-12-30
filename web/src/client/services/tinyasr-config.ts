export const TINYASR_SAMPLE_RATE = 16_000;
export const TINYASR_CACHE_NAME = "helsinki-moves-tinyasr-v1";
export const TINYASR_MODEL_BASE_URL =
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/";
export const TINYASR_WASM_URLS = {
  relaxed: "/wasm/tinyasr-relaxed.wasm",
  standard: "/wasm/tinyasr.wasm",
} as const;

const TINYASR_SUPPORTED_LANGUAGES = ["fi", "en"] as const;
export type TinyAsrLanguage = (typeof TINYASR_SUPPORTED_LANGUAGES)[number];

export const TINYASR_DEFAULT_LANGUAGE: TinyAsrLanguage = "fi";
export const TINYASR_LID_CANDIDATES = "fi,en";
const TINYASR_ENGLISH_MIN_CONFIDENCE = 0.75;

export const TINYASR_MODEL_FILES = {
  en: "en-ru-uk.tzf.gz",
  fi: "hu-fi-et.tzf.gz",
  lid: "tinylid.bin.gz",
  vad: "silero_vad.onnx.gz",
} as const;

export interface TinyAsrWordToken {
  join?: boolean;
  text: string;
}

export interface TinyAsrLanguageDetection {
  detected: boolean;
  lang: string;
  probability: number;
}

export function getTinyAsrModelUrl(
  fileName: string,
  baseUrl = TINYASR_MODEL_BASE_URL
): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return `${normalizedBase}${fileName}`;
}

export function selectTinyAsrLanguage(
  detection: TinyAsrLanguageDetection,
  minEnglishConfidence = TINYASR_ENGLISH_MIN_CONFIDENCE
): TinyAsrLanguage {
  if (
    detection.detected &&
    detection.lang.trim().toLowerCase() === "en" &&
    detection.probability >= minEnglishConfidence
  ) {
    return "en";
  }

  return TINYASR_DEFAULT_LANGUAGE;
}

function appendWordToken(parts: string[], word: TinyAsrWordToken): void {
  const raw = String(word.text || "");
  if (!raw || /^\s+$/.test(raw)) {
    return;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return;
  }

  if (parts.length > 0 && !word.join) {
    parts.push(" ");
  }
  parts.push(trimmed);
}

export function formatTinyAsrWords(
  chunks: ReadonlyArray<ReadonlyArray<TinyAsrWordToken>>
): string {
  const parts: string[] = [];
  for (const chunk of chunks) {
    for (const word of chunk) {
      appendWordToken(parts, word);
    }
  }

  return parts
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.,!?;:\s]+|[.,!?;:\s]+$/g, "");
}
