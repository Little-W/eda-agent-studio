import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export const DFT_IDE_OPEN_EVENT = "dft-studio:open-in-ide";

export type IdeViewMode = "closed" | "side-panel" | "main-tab";

export interface IdeOpenRequest {
  path: string;
  lineNumber?: number;
  column?: number;
  viewMode?: Exclude<IdeViewMode, "closed">;
  source?: "chat" | "eda-report" | "explorer" | "manual";
}

export interface IdeFileTab {
  path: string;
  name: string;
  language: string;
  content: string;
  savedContent: string;
  dirty: boolean;
  cursorLine: number;
  cursorColumn: number;
  targetLineNumber?: number;
  targetColumn?: number;
  highlightToken?: number;
}

export interface IdeFileAdapter {
  readFile: (path: string) => Promise<{
    path: string;
    content: string;
    language?: string;
  }>;
  writeFile: (path: string, content: string) => Promise<{ path: string; savedAt?: string }>;
  listFiles?: () => Promise<
    Array<{
      path: string;
      name: string;
      kind: "rtl" | "script" | "constraint" | "report" | "other";
      size: number;
    }>
  >;
}

const EDA_AND_CODE_EXTENSIONS = new Set([
  "sv",
  "svh",
  "v",
  "vh",
  "vhd",
  "vhdl",
  "tcl",
  "sdc",
  "xdc",
  "rpt",
  "log",
  "summary",
  "lef",
  "def",
  "lib",
  "spf",
  "stil",
  "upf",
  "cpf",
  "do",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "sh",
  "json",
  "yaml",
  "yml",
  "toml",
  "md",
  "c",
  "h",
  "cpp",
  "hpp",
  "rs",
]);

export function detectIdeLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  switch (ext) {
    case "sv":
    case "svh":
    case "v":
    case "vh":
      return "systemverilog";
    case "tcl":
    case "do":
      return "tcl";
    case "sdc":
    case "xdc":
      return "sdc";
    case "rpt":
    case "log":
    case "summary":
      return "eda-log";
    case "json":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "toml":
      return "toml";
    case "py":
      return "python";
    case "sh":
      return "shell";
    case "ts":
    case "tsx":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
      return "javascript";
    case "md":
      return "markdown";
    default:
      return "plaintext";
  }
}

/**
 * Parses chat/markdown file references such as:
 * - `rtl/top.sv`
 * - `rtl/top.sv:42`
 * - `reports/timing.rpt:128:5`
 * - `file:///abs/path/design.tcl#L15`
 */
export function parseIdeFileReference(rawHref: string): IdeOpenRequest | null {
  if (!rawHref || typeof rawHref !== "string") return null;
  let cleaned = rawHref.trim();
  if (!cleaned) return null;
  if (/^(?:https?|mailto|paseo|javascript|data):/i.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith("file://")) {
    cleaned = decodeURIComponent(cleaned.slice("file://".length));
  }

  let lineNumber: number | undefined;
  let column: number | undefined;

  const hashLineMatch = /#L(\d+)(?:C(\d+))?$/i.exec(cleaned);
  if (hashLineMatch) {
    lineNumber = Number.parseInt(hashLineMatch[1]!, 10);
    if (hashLineMatch[2]) column = Number.parseInt(hashLineMatch[2], 10);
    cleaned = cleaned.slice(0, hashLineMatch.index);
  } else {
    const colonMatch = /:(\d+)(?::(\d+))?$/.exec(cleaned);
    if (colonMatch) {
      lineNumber = Number.parseInt(colonMatch[1]!, 10);
      if (colonMatch[2]) column = Number.parseInt(colonMatch[2], 10);
      cleaned = cleaned.slice(0, colonMatch.index);
    }
  }

  const normalizedPath = cleaned.replace(/^`+|`+$/g, "").trim();
  if (!normalizedPath) return null;
  const dotIdx = normalizedPath.lastIndexOf(".");
  if (dotIdx === -1) return null;
  const ext = normalizedPath.slice(dotIdx + 1).toLowerCase();
  if (!EDA_AND_CODE_EXTENSIONS.has(ext)) return null;

  return {
    path: normalizedPath,
    lineNumber: lineNumber && lineNumber > 0 ? lineNumber : undefined,
    column: column && column > 0 ? column : undefined,
  };
}

export function dispatchOpenInIde(request: IdeOpenRequest): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<IdeOpenRequest>(DFT_IDE_OPEN_EVENT, { detail: request }));
}

export function subscribeOpenInIde(handler: (request: IdeOpenRequest) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<IdeOpenRequest>).detail;
    if (detail && typeof detail.path === "string" && detail.path.trim()) {
      handler(detail);
    }
  };
  window.addEventListener(DFT_IDE_OPEN_EVENT, listener);
  return () => window.removeEventListener(DFT_IDE_OPEN_EVENT, listener);
}

export interface IdeWorkspaceContextValue {
  tabs: IdeFileTab[];
  activeFilePath: string | null;
  activeTab: IdeFileTab | null;
  viewMode: IdeViewMode;
  sidePanelWidth: number;
  vimEnabled: boolean;
  vimModeLabel: string;
  loadingPath: string | null;
  savingPath: string | null;
  lastSavedAt: string | null;
  error: string | null;
  workspaceFiles: Array<{
    path: string;
    name: string;
    kind: "rtl" | "script" | "constraint" | "report" | "other";
    size: number;
  }>;
  openFile: (request: IdeOpenRequest) => Promise<void>;
  closeTab: (filePath: string) => void;
  setActiveTab: (filePath: string) => void;
  updateTabContent: (filePath: string, content: string) => void;
  saveFile: (filePath?: string) => Promise<void>;
  refreshWorkspaceFiles: () => Promise<void>;
  setViewMode: (mode: IdeViewMode) => void;
  toggleDockMode: () => void;
  toggleSidePanel: () => void;
  setSidePanelWidth: (width: number) => void;
  setVimEnabled: (enabled: boolean) => void;
  setVimModeLabel: (label: string) => void;
  setCursorPosition: (filePath: string, line: number, column: number) => void;
}

const IdeWorkspaceContext = createContext<IdeWorkspaceContextValue | null>(null);

const VIM_PREF_STORAGE_KEY = "dft-studio:ide:vim-enabled";
const PANEL_WIDTH_STORAGE_KEY = "dft-studio:ide:side-panel-width";

function clampSidePanelWidth(width: number): number {
  return Math.max(320, Math.min(1100, Math.round(width)));
}

export function IdeWorkspaceProvider({
  adapter,
  initialViewMode = "closed",
  children,
}: {
  adapter: IdeFileAdapter;
  initialViewMode?: IdeViewMode;
  children: ReactNode;
}) {
  const [tabs, setTabs] = useState<IdeFileTab[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<IdeViewMode>(initialViewMode);
  const [sidePanelWidth, setSidePanelWidthState] = useState<number>(() => {
    if (typeof window === "undefined") return 540;
    const saved = Number(window.localStorage?.getItem(PANEL_WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) && saved >= 320 ? clampSidePanelWidth(saved) : 540;
  });
  const [vimEnabled, setVimEnabledState] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const saved = window.localStorage?.getItem(VIM_PREF_STORAGE_KEY);
    return saved === null ? true : saved === "true";
  });
  const [vimModeLabel, setVimModeLabel] = useState<string>("-- NORMAL --");
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [savingPath, setSavingPath] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<
    Array<{
      path: string;
      name: string;
      kind: "rtl" | "script" | "constraint" | "report" | "other";
      size: number;
    }>
  >([]);

  const tabsRef = useRef<IdeFileTab[]>(tabs);
  tabsRef.current = tabs;
  const activeFileRef = useRef<string | null>(activeFilePath);
  activeFileRef.current = activeFilePath;

  const setSidePanelWidth = useCallback((width: number) => {
    const clamped = clampSidePanelWidth(width);
    setSidePanelWidthState(clamped);
    try {
      window.localStorage?.setItem(PANEL_WIDTH_STORAGE_KEY, String(clamped));
    } catch {}
  }, []);

  const setVimEnabled = useCallback((enabled: boolean) => {
    setVimEnabledState(enabled);
    setVimModeLabel(enabled ? "-- NORMAL --" : "STANDARD");
    try {
      window.localStorage?.setItem(VIM_PREF_STORAGE_KEY, String(enabled));
    } catch {}
  }, []);

  const refreshWorkspaceFiles = useCallback(async () => {
    if (!adapter.listFiles) return;
    try {
      const files = await adapter.listFiles();
      setWorkspaceFiles(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [adapter]);

  const openFile = useCallback(
    async (request: IdeOpenRequest) => {
      const normalizedPath = request.path.trim();
      if (!normalizedPath) return;
      setError(null);
      setViewMode((prev) => request.viewMode ?? (prev === "closed" ? "side-panel" : prev));

      const existing = tabsRef.current.find((tab) => tab.path === normalizedPath);
      const token = Date.now();
      if (existing) {
        setActiveFilePath(normalizedPath);
        if (request.lineNumber) {
          setTabs((prev) =>
            prev.map((tab) =>
              tab.path === normalizedPath
                ? {
                    ...tab,
                    cursorLine: request.lineNumber!,
                    cursorColumn: request.column ?? 1,
                    targetLineNumber: request.lineNumber,
                    targetColumn: request.column ?? 1,
                    highlightToken: token,
                  }
                : tab,
            ),
          );
        }
        return;
      }

      setLoadingPath(normalizedPath);
      try {
        const result = await adapter.readFile(normalizedPath);
        const resolvedPath = result.path || normalizedPath;
        const name = resolvedPath.split("/").pop() || resolvedPath;
        const language = result.language || detectIdeLanguageFromPath(resolvedPath);
        const line = request.lineNumber ?? 1;
        const col = request.column ?? 1;
        const newTab: IdeFileTab = {
          path: resolvedPath,
          name,
          language,
          content: result.content,
          savedContent: result.content,
          dirty: false,
          cursorLine: line,
          cursorColumn: col,
          targetLineNumber: request.lineNumber,
          targetColumn: request.column,
          highlightToken: token,
        };
        setTabs((prev) => {
          const withoutDup = prev.filter((t) => t.path !== resolvedPath);
          return [...withoutDup, newTab];
        });
        setActiveFilePath(resolvedPath);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingPath(null);
      }
    },
    [adapter],
  );

  const closeTab = useCallback((filePath: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.path !== filePath);
      setActiveFilePath((currentActive) => {
        if (currentActive !== filePath) return currentActive;
        return next.length > 0 ? next[next.length - 1]!.path : null;
      });
      return next;
    });
  }, []);

  const setActiveTab = useCallback((filePath: string) => {
    setActiveFilePath(filePath);
  }, []);

  const updateTabContent = useCallback((filePath: string, content: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.path === filePath
          ? { ...tab, content, dirty: content !== tab.savedContent }
          : tab,
      ),
    );
  }, []);

  const setCursorPosition = useCallback((filePath: string, line: number, column: number) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.path === filePath ? { ...tab, cursorLine: line, cursorColumn: column } : tab,
      ),
    );
  }, []);

  const saveFile = useCallback(
    async (explicitPath?: string) => {
      const targetPath = explicitPath ?? activeFileRef.current;
      if (!targetPath) return;
      const tab = tabsRef.current.find((t) => t.path === targetPath);
      if (!tab) return;
      setSavingPath(targetPath);
      setError(null);
      try {
        const res = await adapter.writeFile(tab.path, tab.content);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === tab.path ? { ...t, savedContent: tab.content, dirty: false } : t,
          ),
        );
        setLastSavedAt(res.savedAt ?? new Date().toISOString());
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingPath(null);
      }
    },
    [adapter],
  );

  const toggleDockMode = useCallback(() => {
    setViewMode((prev) => (prev === "main-tab" ? "side-panel" : "main-tab"));
  }, []);

  const toggleSidePanel = useCallback(() => {
    setViewMode((prev) => (prev === "closed" ? "side-panel" : "closed"));
  }, []);

  // Listen to global deep-link events from chat markdown and eda-toolbox reports
  useEffect(() => {
    return subscribeOpenInIde((request) => {
      void openFile(request);
    });
  }, [openFile]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activeFilePath) ?? null,
    [tabs, activeFilePath],
  );

  const value = useMemo<IdeWorkspaceContextValue>(
    () => ({
      tabs,
      activeFilePath,
      activeTab,
      viewMode,
      sidePanelWidth,
      vimEnabled,
      vimModeLabel,
      loadingPath,
      savingPath,
      lastSavedAt,
      error,
      workspaceFiles,
      openFile,
      closeTab,
      setActiveTab,
      updateTabContent,
      saveFile,
      refreshWorkspaceFiles,
      setViewMode,
      toggleDockMode,
      toggleSidePanel,
      setSidePanelWidth,
      setVimEnabled,
      setVimModeLabel,
      setCursorPosition,
    }),
    [
      tabs,
      activeFilePath,
      activeTab,
      viewMode,
      sidePanelWidth,
      vimEnabled,
      vimModeLabel,
      loadingPath,
      savingPath,
      lastSavedAt,
      error,
      workspaceFiles,
      openFile,
      closeTab,
      setActiveTab,
      updateTabContent,
      saveFile,
      refreshWorkspaceFiles,
      toggleDockMode,
      toggleSidePanel,
      setSidePanelWidth,
      setVimEnabled,
      setCursorPosition,
    ],
  );

  return <IdeWorkspaceContext.Provider value={value}>{children}</IdeWorkspaceContext.Provider>;
}

export function useIdeWorkspace(): IdeWorkspaceContextValue {
  const ctx = useContext(IdeWorkspaceContext);
  if (!ctx) {
    throw new Error("useIdeWorkspace must be used within an IdeWorkspaceProvider");
  }
  return ctx;
}

export function useOptionalIdeWorkspace(): IdeWorkspaceContextValue | null {
  return useContext(IdeWorkspaceContext);
}
