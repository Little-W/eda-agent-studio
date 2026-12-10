import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import type { editor as MonacoEditor } from "monaco-editor";
import { useIdeWorkspace, type IdeFileTab, type IdeViewMode } from "./IdeWorkspaceContext";

type MonacoModule = typeof import("monaco-editor");

interface VimCommands {
  Vim?: {
    defineEx: (name: string, shortName: string, callback: () => void) => void;
  };
}

let customLanguagesRegistered = false;

function registerEdaLanguages(monaco: MonacoModule) {
  if (customLanguagesRegistered) return;
  customLanguagesRegistered = true;

  const registered = new Set(monaco.languages.getLanguages().map((l) => l.id));

  if (!registered.has("systemverilog")) {
    monaco.languages.register({
      id: "systemverilog",
      extensions: [".sv", ".svh", ".v", ".vh"],
    });
    monaco.languages.setMonarchTokensProvider("systemverilog", {
      keywords: [
        "module",
        "endmodule",
        "interface",
        "endinterface",
        "package",
        "endpackage",
        "input",
        "output",
        "inout",
        "wire",
        "reg",
        "logic",
        "bit",
        "int",
        "integer",
        "parameter",
        "localparam",
        "always",
        "always_ff",
        "always_comb",
        "always_latch",
        "assign",
        "begin",
        "end",
        "if",
        "else",
        "case",
        "casex",
        "casez",
        "endcase",
        "for",
        "while",
        "generate",
        "endgenerate",
        "posedge",
        "negedge",
        "function",
        "endfunction",
        "task",
        "endtask",
        "typedef",
        "struct",
        "enum",
        "packed",
        "return",
        "import",
      ],
      tokenizer: {
        root: [
          [/\/\/.*$/, "comment"],
          [/\/\*/, "comment", "@comment"],
          [/`[a-zA-Z_]\w*/, "metatag"],
          [/\b\d+'[bdhoBDHO][0-9a-fA-FxXzZ_]+\b/, "number"],
          [/\b\d+\b/, "number"],
          [/"([^"\\]|\\.)*"/, "string"],
          [
            /[a-zA-Z_]\w*/,
            {
              cases: {
                "@keywords": "keyword",
                "@default": "identifier",
              },
            },
          ],
        ],
        comment: [
          [/[^/*]+/, "comment"],
          [/\*\//, "comment", "@pop"],
          [/[/*]/, "comment"],
        ],
      },
    });
  }

  if (!registered.has("tcl")) {
    monaco.languages.register({ id: "tcl", extensions: [".tcl", ".do"] });
    monaco.languages.setMonarchTokensProvider("tcl", {
      keywords: [
        "set",
        "proc",
        "if",
        "else",
        "elseif",
        "foreach",
        "for",
        "while",
        "switch",
        "return",
        "source",
        "puts",
        "expr",
        "list",
        "lappend",
        "concat",
        "catch",
        "error",
        "exit",
        "file",
        "redirect",
        "analyze",
        "elaborate",
        "current_design",
        "link",
        "compile",
        "compile_ultra",
        "dft_drc",
        "preview_dft",
        "insert_dft",
        "write",
        "write_sdc",
        "report_timing",
        "report_area",
        "report_qor",
        "report_scan_path",
        "set_dft_signal",
        "set_scan_configuration",
        "create_test_protocol",
      ],
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/\$[a-zA-Z_]\w*|\$\{[^}]+\}/, "variable"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/-[a-zA-Z_][\w-]*/, "attribute.name"],
          [/\b\d+(\.\d+)?\b/, "number"],
          [
            /[a-zA-Z_]\w*/,
            {
              cases: {
                "@keywords": "keyword",
                "@default": "identifier",
              },
            },
          ],
        ],
      },
    });
  }

  if (!registered.has("sdc")) {
    monaco.languages.register({ id: "sdc", extensions: [".sdc", ".xdc"] });
    monaco.languages.setMonarchTokensProvider("sdc", {
      keywords: [
        "create_clock",
        "create_generated_clock",
        "set_input_delay",
        "set_output_delay",
        "set_false_path",
        "set_multicycle_path",
        "set_max_delay",
        "set_min_delay",
        "set_clock_uncertainty",
        "set_clock_groups",
        "set_driving_cell",
        "set_load",
        "get_ports",
        "get_pins",
        "get_clocks",
        "get_cells",
        "all_inputs",
        "all_outputs",
      ],
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/-[a-zA-Z_][\w-]*/, "attribute.name"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/\b-?\d+(\.\d+)?\b/, "number"],
          [
            /[a-zA-Z_]\w*/,
            {
              cases: {
                "@keywords": "keyword",
                "@default": "identifier",
              },
            },
          ],
        ],
      },
    });
  }

  if (!registered.has("eda-log")) {
    monaco.languages.register({ id: "eda-log", extensions: [".rpt", ".log", ".summary"] });
    monaco.languages.setMonarchTokensProvider("eda-log", {
      tokenizer: {
        root: [
          [/\b(?:VIOLATED|FAIL|ERROR|Error|Fatal|VIOLATION)\b/, "invalid"],
          [/\b(?:MET|PASS|OK|CLEAN)\b/, "string"],
          [/\b(?:WARNING|Warning|WARN)\b/, "keyword"],
          [
            /\b(?:WNS|TNS|slack|Fault\s+Coverage|Test\s+Coverage|Total\s+cell\s+area|scan\s+chain)\b/i,
            "type",
          ],
          [/\b-?\d+(\.\d+)?%?\b/, "number"],
        ],
      },
    });
  }
}

export interface MonacoVimPaneProps {
  /** Render in the resizable right-side panel or a full-width main tab. */
  variant: Exclude<IdeViewMode, "closed">;
  themeMode?: "dark" | "light";
}

function createPaneStyles(
  background: string,
  surface: string,
  border: string,
  foreground: string,
  muted: string,
) {
  const action: CSSProperties = {
    padding: "3px 8px",
    fontSize: 11,
    borderRadius: 4,
    border: `1px solid ${border}`,
    backgroundColor: "transparent",
    color: foreground,
    cursor: "pointer",
  };
  const tab: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "4px 8px",
    borderRadius: 4,
    backgroundColor: "transparent",
    border: "1px solid transparent",
    cursor: "pointer",
    fontSize: 12,
  };
  const handle: CSSProperties = { width: 5, cursor: "col-resize", flexShrink: 0 };
  const file: CSSProperties = {
    display: "flex",
    width: "100%",
    justifyContent: "space-between",
    padding: "4px 10px",
    border: "none",
    background: "transparent",
    color: foreground,
    textAlign: "left",
    cursor: "pointer",
    fontSize: 12,
  };
  return {
    root: {
      display: "flex",
      flexDirection: "row",
      position: "relative",
      height: "100%",
      backgroundColor: background,
      color: foreground,
    },
    dockBorder: `1px solid ${border}`,
    handle,
    draggingHandle: { ...handle, backgroundColor: "#007acc" },
    explorer: {
      width: 240,
      borderRight: `1px solid ${border}`,
      backgroundColor: surface,
      display: "flex",
      flexDirection: "column",
      flexShrink: 0,
    },
    search: { padding: 8, borderBottom: `1px solid ${border}` },
    searchInput: {
      width: "100%",
      padding: "4px 8px",
      backgroundColor: background,
      color: foreground,
      border: `1px solid ${border}`,
      borderRadius: 4,
      fontSize: 12,
    },
    fileList: { flex: 1, overflowY: "auto", padding: "4px 0" },
    file,
    activeFile: { ...file, background: "#094771" },
    fileName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    fileKind: { color: muted, fontSize: 10, marginLeft: 6 },
    body: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
    toolbar: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      backgroundColor: surface,
      borderBottom: `1px solid ${border}`,
      padding: "4px 8px",
      gap: 8,
    },
    tabStrip: { display: "flex", alignItems: "center", overflowX: "auto", gap: 4 },
    emptyTabs: { color: muted, fontSize: 12 },
    tab,
    activeTab: { ...tab, backgroundColor: background, border: `1px solid ${border}` },
    closeTab: {
      border: "none",
      background: "transparent",
      color: muted,
      cursor: "pointer",
      padding: 0,
    },
    actions: { display: "flex", alignItems: "center", gap: 6, flexShrink: 0 },
    action,
    vimActive: { ...action, backgroundColor: "#2ea043", color: "#ffffff" },
    cleanFile: { ...action, opacity: 0.5, cursor: "default" },
    hide: { ...action, padding: "3px 6px", color: muted },
    error: { padding: "6px 10px", backgroundColor: "#5a1d1d", color: "#fff", fontSize: 12 },
    editorArea: { flex: 1, position: "relative", minHeight: 0 },
    editorHost: { width: "100%", height: "100%" },
    fallback: {
      width: "100%",
      height: "100%",
      resize: "none",
      border: "none",
      padding: 12,
      fontFamily: "monospace",
      fontSize: 13,
      backgroundColor: background,
      color: foreground,
    },
    status: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "3px 10px",
      fontSize: 11,
      backgroundColor: "#007acc",
      color: "#ffffff",
      gap: 12,
    },
    statusMessages: { display: "flex", alignItems: "center", gap: 10 },
    statusFile: { display: "flex", alignItems: "center", gap: 12 },
  } satisfies Record<string, CSSProperties | string>;
}

type PaneStyles = ReturnType<typeof createPaneStyles>;
type PaneVariant = MonacoVimPaneProps["variant"];

const PANE_STYLES = {
  dark: createPaneStyles("#1e1e1e", "#252526", "#3c3c3c", "#d4d4d4", "#8b949e"),
  light: createPaneStyles("#ffffff", "#f3f3f3", "#d4d4d4", "#1e1e1e", "#6b7280"),
};

export function MonacoVimPane({ variant, themeMode = "dark" }: MonacoVimPaneProps) {
  const { viewMode, sidePanelWidth, setSidePanelWidth, error } = useIdeWorkspace();
  const [fileFilter, setFileFilter] = useState("");
  const [resizing, setResizing] = useState(false);
  const stopResizeRef = useRef<(() => void) | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const visible = viewMode === variant;
  const docked = variant === "side-panel";
  const styles = PANE_STYLES[themeMode];

  const paneStyle = useMemo<CSSProperties>(
    () => ({
      ...styles.root,
      width: docked ? sidePanelWidth : "100%",
      minWidth: docked ? 320 : undefined,
      borderLeft: docked ? styles.dockBorder : undefined,
      userSelect: resizing ? "none" : undefined,
    }),
    [styles, docked, sidePanelWidth, resizing],
  );

  useEffect(() => {
    if (!visible) setResizing(false);
    return () => stopResizeRef.current?.();
  }, [visible]);

  const startResize = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      stopResizeRef.current?.();
      setResizing(true);
      const startX = event.clientX;
      const onMove = (moveEvent: MouseEvent) =>
        setSidePanelWidth(sidePanelWidth + startX - moveEvent.clientX);
      const stop = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        stopResizeRef.current = null;
      };
      const onUp = () => {
        stop();
        setResizing(false);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      stopResizeRef.current = stop;
    },
    [sidePanelWidth, setSidePanelWidth],
  );

  if (!visible) return null;

  return (
    <div data-testid={`monaco-vim-pane-${variant}`} style={paneStyle}>
      {docked ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize IDE side panel"
          onMouseDown={startResize}
          style={resizing ? styles.draggingHandle : styles.handle}
        />
      ) : (
        <IdeFileExplorer fileFilter={fileFilter} setFileFilter={setFileFilter} styles={styles} />
      )}
      <div style={styles.body}>
        <IdeToolbar docked={docked} styles={styles} />
        {error ? <div style={styles.error}>{error}</div> : null}
        <MonacoEditorArea
          key={themeMode}
          variant={variant}
          themeMode={themeMode}
          styles={styles}
          vimStatusRef={vimStatusRef}
        />
        <IdeStatusBar styles={styles} vimStatusRef={vimStatusRef} />
      </div>
    </div>
  );
}

function IdeFileExplorer({
  fileFilter,
  setFileFilter,
  styles,
}: {
  fileFilter: string;
  setFileFilter: (filter: string) => void;
  styles: PaneStyles;
}) {
  const { activeFilePath, workspaceFiles, openFile, refreshWorkspaceFiles } = useIdeWorkspace();
  const query = fileFilter.trim().toLowerCase();
  const files = query
    ? workspaceFiles.filter((file) => file.path.toLowerCase().includes(query))
    : workspaceFiles;

  useEffect(() => {
    void refreshWorkspaceFiles();
  }, [refreshWorkspaceFiles]);

  const handleFilterChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setFileFilter(event.target.value);
    },
    [setFileFilter],
  );

  const openExplorerFile = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      void openFile({ path: event.currentTarget.value, source: "explorer" });
    },
    [openFile],
  );

  return (
    <aside style={styles.explorer}>
      <div style={styles.search}>
        <input
          type="text"
          placeholder="Filter RTL / Tcl / Reports..."
          value={fileFilter}
          onChange={handleFilterChange}
          style={styles.searchInput}
        />
      </div>
      <div style={styles.fileList}>
        {files.map((file) => (
          <button
            key={file.path}
            type="button"
            value={file.path}
            onClick={openExplorerFile}
            style={file.path === activeFilePath ? styles.activeFile : styles.file}
          >
            <span style={styles.fileName}>{file.path}</span>
            <span style={styles.fileKind}>{file.kind.toUpperCase()}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

function IdeToolbar({ docked, styles }: { docked: boolean; styles: PaneStyles }) {
  const {
    tabs,
    activeTab,
    setActiveTab,
    closeTab,
    vimEnabled,
    setVimEnabled,
    savingPath,
    saveFile,
    toggleDockMode,
    setViewMode,
  } = useIdeWorkspace();

  const toggleVim = useCallback(() => setVimEnabled(!vimEnabled), [setVimEnabled, vimEnabled]);
  const saveActiveFile = useCallback(() => void saveFile(), [saveFile]);
  const hide = useCallback(() => setViewMode("closed"), [setViewMode]);

  return (
    <div style={styles.toolbar}>
      <div style={styles.tabStrip}>
        {tabs.length === 0 ? (
          <span style={styles.emptyTabs}>
            Click any RTL, Tcl, SDC, or report link to open in IDE
          </span>
        ) : (
          tabs.map((tab) => (
            <IdeTab
              key={tab.path}
              tab={tab}
              active={tab.path === activeTab?.path}
              selectTab={setActiveTab}
              closeTab={closeTab}
              styles={styles}
            />
          ))
        )}
      </div>
      <div style={styles.actions}>
        <button
          type="button"
          onClick={toggleVim}
          title="Toggle Vim keybindings (monaco-vim)"
          style={vimEnabled ? styles.vimActive : styles.action}
        >
          VIM: {vimEnabled ? "ON" : "OFF"}
        </button>
        <button
          type="button"
          disabled={!activeTab?.dirty || Boolean(savingPath)}
          onClick={saveActiveFile}
          style={activeTab?.dirty ? styles.action : styles.cleanFile}
        >
          {savingPath ? "Saving..." : "Save"}
        </button>
        <button
          type="button"
          onClick={toggleDockMode}
          style={styles.action}
          title={
            docked
              ? "Expand IDE into full-width main tab"
              : "Dock IDE into collapsible right-side panel"
          }
        >
          {docked ? "Expand Tab" : "Dock Right"}
        </button>
        {docked ? (
          <button
            type="button"
            onClick={hide}
            aria-label="Collapse IDE side panel"
            style={styles.hide}
          >
            Hide
          </button>
        ) : null}
      </div>
    </div>
  );
}

function IdeTab({
  tab,
  active,
  selectTab,
  closeTab,
  styles,
}: {
  tab: IdeFileTab;
  active: boolean;
  selectTab: (path: string) => void;
  closeTab: (path: string) => void;
  styles: PaneStyles;
}) {
  const { path, name, dirty } = tab;
  const select = useCallback(() => selectTab(path), [selectTab, path]);
  const close = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      closeTab(path);
    },
    [closeTab, path],
  );

  return (
    <div style={active ? styles.activeTab : styles.tab} onClick={select}>
      <span>
        {name}
        {dirty ? " ●" : ""}
      </span>
      <button type="button" aria-label={`Close ${name}`} onClick={close} style={styles.closeTab}>
        ×
      </button>
    </div>
  );
}

interface MonacoSession {
  monaco: MonacoModule;
  editor: MonacoEditor.IStandaloneCodeEditor;
}

function MonacoEditorArea({
  variant,
  themeMode,
  styles,
  vimStatusRef,
}: {
  variant: PaneVariant;
  themeMode: NonNullable<MonacoVimPaneProps["themeMode"]>;
  styles: PaneStyles;
  vimStatusRef: RefObject<HTMLDivElement | null>;
}) {
  const { activeTab, saveFile, updateTabContent, setCursorPosition, vimEnabled, setVimModeLabel } =
    useIdeWorkspace();
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const vimSessionRef = useRef<{ dispose: () => void } | null>(null);
  const decorationsRef = useRef<MonacoEditor.IEditorDecorationsCollection | null>(null);
  const applyingContentRef = useRef(false);
  const [session, setSession] = useState<MonacoSession | null>(null);
  const [monacoFailed, setMonacoFailed] = useState(false);

  const saveFromEditor = useEffectEvent(() => void saveFile());
  const recordContent = useEffectEvent((value: string) => {
    if (activeTab && !applyingContentRef.current) updateTabContent(activeTab.path, value);
  });
  const recordPosition = useEffectEvent(
    ({ lineNumber, column }: { lineNumber: number; column: number }) => {
      if (activeTab && !applyingContentRef.current)
        setCursorPosition(activeTab.path, lineNumber, column);
    },
  );

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    let cancelled = false;
    const subscriptions: { dispose: () => void }[] = [];
    const dispose = () => {
      vimSessionRef.current?.dispose();
      vimSessionRef.current = null;
      decorationsRef.current?.clear();
      decorationsRef.current = null;
      for (const subscription of subscriptions.splice(0).toReversed()) subscription.dispose();
    };

    void (async () => {
      try {
        const monaco = await import("monaco-editor");
        if (cancelled) return;
        registerEdaLanguages(monaco);
        const editor = monaco.editor.create(host, {
          theme: themeMode === "dark" ? "vs-dark" : "vs",
          automaticLayout: true,
          minimap: { enabled: variant === "main-tab" },
          fontSize: 13,
          lineNumbers: "on",
          scrollBeyondLastLine: false,
          renderLineHighlight: "all",
        });
        subscriptions.push(editor);
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveFromEditor());
        subscriptions.push(editor.onDidChangeModelContent(() => recordContent(editor.getValue())));
        subscriptions.push(
          editor.onDidChangeCursorPosition(({ position }) => recordPosition(position)),
        );
        decorationsRef.current = editor.createDecorationsCollection();
        setSession({ monaco, editor });
      } catch {
        if (cancelled) return;
        dispose();
        setMonacoFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      dispose();
    };
  }, [themeMode, variant]);

  useEffect(() => {
    if (!vimEnabled) {
      setVimModeLabel("STANDARD");
      return;
    }
    if (monacoFailed) {
      setVimModeLabel("VIM (unavailable)");
      return;
    }
    if (!session) return;

    let cancelled = false;
    void (async () => {
      try {
        const { VimMode, initVimMode } = await import("monaco-vim");
        if (cancelled) return;
        const vimCommands = VimMode as VimCommands;
        vimCommands.Vim?.defineEx("write", "w", () => saveFromEditor());
        vimSessionRef.current = initVimMode(session.editor, vimStatusRef.current);
        setVimModeLabel("-- NORMAL --");
      } catch {
        if (!cancelled) setVimModeLabel("VIM (unavailable)");
      }
    })();

    return () => {
      cancelled = true;
      vimSessionRef.current?.dispose();
      vimSessionRef.current = null;
    };
  }, [session, monacoFailed, vimEnabled, vimStatusRef, setVimModeLabel]);

  const { editor, monaco } = session ?? {};
  const content = activeTab?.content ?? "";
  const language = activeTab?.language ?? "plaintext";
  useEffect(() => {
    if (!editor || editor.getValue() === content) return;
    applyingContentRef.current = true;
    try {
      editor.setValue(content);
    } finally {
      applyingContentRef.current = false;
    }
  }, [editor, content]);

  useEffect(() => {
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    monaco.editor.setModelLanguage(model, language);
    editor.updateOptions({ wordWrap: language === "eda-log" ? "on" : "off" });
  }, [editor, monaco, language]);

  const positionEditor = useEffectEvent(
    (currentEditor: MonacoEditor.IStandaloneCodeEditor, currentMonaco: MonacoModule) => {
      const decorations = decorationsRef.current;
      decorations?.clear();
      if (!activeTab) return;
      const line = activeTab.targetLineNumber ?? activeTab.cursorLine;
      const column = activeTab.targetColumn ?? activeTab.cursorColumn;
      currentEditor.setPosition({ lineNumber: line, column });
      currentEditor.revealLineInCenter(line);
      currentEditor.focus();
      if (activeTab.targetLineNumber) {
        decorations?.set([
          {
            range: new currentMonaco.Range(line, 1, line, 1),
            options: { isWholeLine: true, className: "dft-ide-deeplink-highlight" },
          },
        ]);
      }
    },
  );

  const path = activeTab?.path;
  const targetLine = activeTab?.targetLineNumber;
  const targetColumn = activeTab?.targetColumn;
  const highlightToken = activeTab?.highlightToken;
  useEffect(() => {
    if (editor && monaco) positionEditor(editor, monaco);
  }, [editor, monaco, path, targetLine, targetColumn, highlightToken]);

  const handleFallbackChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      if (path) updateTabContent(path, event.target.value);
    },
    [path, updateTabContent],
  );

  const handleFallbackKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveFile();
      }
    },
    [saveFile],
  );

  return (
    <div style={styles.editorArea}>
      {monacoFailed ? (
        <textarea
          aria-label="Code editor fallback"
          value={content}
          onChange={handleFallbackChange}
          onKeyDown={handleFallbackKeyDown}
          style={styles.fallback}
        />
      ) : (
        <div ref={editorHostRef} style={styles.editorHost} />
      )}
    </div>
  );
}

function IdeStatusBar({
  styles,
  vimStatusRef,
}: {
  styles: PaneStyles;
  vimStatusRef: RefObject<HTMLDivElement | null>;
}) {
  const { activeTab, vimEnabled, vimModeLabel, loadingPath, lastSavedAt } = useIdeWorkspace();
  const statusLabel = vimEnabled ? vimModeLabel : "STANDARD";
  return (
    <div style={styles.status}>
      <div style={styles.statusMessages}>
        <div data-testid="monaco-vim-statusbar">
          <div ref={vimStatusRef} />
          {statusLabel !== "-- NORMAL --" ? <span>{statusLabel}</span> : null}
        </div>
        {loadingPath ? <span>Loading {loadingPath}...</span> : null}
        {lastSavedAt ? <span>Saved</span> : null}
      </div>
      <div style={styles.statusFile}>
        {activeTab ? (
          <>
            <span>
              Ln {activeTab.cursorLine}, Col {activeTab.cursorColumn}
            </span>
            <span>{activeTab.language.toUpperCase()}</span>
            <span>{activeTab.path}</span>
          </>
        ) : (
          <span>No file open</span>
        )}
      </div>
    </div>
  );
}
