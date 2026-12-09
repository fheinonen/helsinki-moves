export type AppView = "wait" | "ride";

export function parseAppView(value: unknown): AppView {
  return String(value ?? "").trim().toLowerCase() === "ride" ? "ride" : "wait";
}
