export interface ReportLink {
  workspaceId: string;
  path: string;
  digest: string;
  line?: number;
}
function encode(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function reportMarkdown({ workspaceId, path, digest, line }: ReportLink) {
  const normal = path.replace(/\\/g, "/");
  const absolute = normal.startsWith("/") ? normal : "/" + normal;
  const location = absolute.split("/").map(encode).join("/");
  const name = normal
    .split("/")
    .at(-1)!
    .replace(/([\\[\]*_\x60])/g, "\\$1")
    .replace(/[\r\n]/g, " ");
  return (
    "[" +
    name +
    "](file://" +
    location +
    "?eda-report=" +
    encode(workspaceId) +
    "&v=" +
    digest +
    (line ? "#L" + line : "") +
    ")"
  );
}

export function parseReportHref(href: string): ReportLink | undefined {
  const match =
    /^file:\/\/(\/[^\s?#]+)\?eda-report=([^\s&#]+)&v=([a-f0-9]{64})(?:#L([1-9]\d{0,8}))?$/.exec(
      href,
    );
  if (!match) return;
  try {
    const path = decodeURIComponent(match[1]!).replace(/^\/([A-Za-z]:\/)/, "$1");
    const workspaceId = decodeURIComponent(match[2]!);
    if (
      path.length > 4096 ||
      path.includes("\\") ||
      Array.from(path).some((c) => c.charCodeAt(0) < 32) ||
      path.split("/").some((part) => part === ".." || part === ".")
    )
      return;
    return {
      path,
      workspaceId,
      digest: match[3]!,
      ...(match[4] ? { line: Number(match[4]) } : {}),
    };
  } catch {
    return;
  }
}
