export class WfError extends Error {
  code;
  constructor(message, code, extras) {
    super(message);
    this.name = "WfError";
    this.code = code;
    if (extras) Object.assign(this, extras);
  }
}
export function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (
    error !== null &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error ?? "");
}
