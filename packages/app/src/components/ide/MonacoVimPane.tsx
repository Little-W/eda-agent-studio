import { useCallback, useEffect, useRef, useState } from "react";
import { useIdeWorkspace, type IdeViewMode } from "./IdeWorkspaceContext";

interface MonacoEditorInstance {
  getValue: () => string;
  setValue: (value: string) => void;
  getModel: () => unknown;
  setModel: (model: unknown) => void;
  revealLineInCenter: (lineNumber: number) => void;
  setPosition: (pos: { lineNumber: number; column: number }) => void;
  focus: () => void;
  layout: () => void;
  dispose: () => void;
  deltaDecorations: (oldDecorations: string[], newDecorations: unknown[]) => string[];
  onDidChangeModelContent: (cb: () => void) => { dispose: () => void };
  onDidChangeCursorPosition: (
    cb: (e: { position: { lineNumber: number; column: number } }) => void,
  ) => { dispose: () => void };
  addCommand: (keybinding: number, handler: () => void) => string | null;
}

interface MonacoModule {
  editor: {
    create: (container: HTMLElement, options: Record<string, unknown>) => MonacoEditorInstance;
    createModel: (value: string, language?: string) => unknown;
    setModelLanguage: (model: unknown, languageId: string) => void;
    defineTheme: (name: string, data: Record<string, unknown>) => void;
  };
  languages: {
    getLanguages: () => Array<{ id: string }>;
    register: (def: { id: string; extensions?: string[] }) => void;
    setMonarchTokensProvider: (id: string, provider: Record<string, unknown>) => void;
  };
  KeyMod: { CtrlCmd: number };
  KeyCode: { KeyS: number };
  Range: new (startLine: number, startCol: number, endLine: number, endCol: number) => unknown;
}

interface MonacoVimModule {
  initVimMode: (editor: unknown, statusBar: HTMLElement | null) => { dispose: () => void };
  VimMode?: {
    Vim?: {
      defineEx: (name: string, shortName: string, callback: () => void) => void;
    };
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
          [/\b(?:WNS|TNS|slack|Fault\s+Coverage|Test\s+Coverage|Total\s+cell\s+area|scan\s+chain)\b/i, "type"],
          [/\b-?\d+(\.\d+)?%?\b/, "number"],
        ],
      },
    });
  }
}

export interface MonacoVimPaneProps {
  /** Render inside the collapsible/resizable right-side panel or as a dedicated full-width main tab. */
  variant: Exclude<IdeViewMode, "closed">;
  themeMode?: "dark" | "light";
}

export function MonacoVimPane({ variant, themeMode = "dark" }: MonacoVimPaneProps) {
  const {
    tabs,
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
    setSidePanelWidth,
    setVimEnabled,
    setVimModeLabel,
    setCursorPosition,
  } = useIdeWorkspace();

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<MonacoEditorInstance | null>(null);
  const monacoRef = useRef<MonacoModule | null>(null);
  const vimSessionRef = useRef<{ dispose: () => void } | null>(null);
  const decorationsRef = useRef<string[]>([]);
  const suppressChangeRef = useRef(false);

  const [monacoFailed, setMonacoFailed] = useState(false);
  const [fileFilter, setFileFilter] = useState("");
  const [resizing, setResizing] = useState(false);

  const saveFileRef = useRef(saveFile);
  saveFileRef.current = saveFile;
  const activePathRef = useRef(activeTab?.path ?? null);
  activePathRef.current = activeTab?.path ?? null;

  // Load file list when opened in main-tab mode
  useEffect(() => {
    if (viewMode === variant && variant === "main-tab") {
      void refreshWorkspaceFiles();
    }
  }, [viewMode, variant, refreshWorkspaceFiles]);

  // Mount Monaco editor on web/Electron
  useEffect(() => {
    if (viewMode !== variant) return;
    if (typeof window === "undefined" || !editorHostRef.current) return;

    let cancelled = false;
    let contentSub: { dispose: () => void } | null = null;
    let cursorSub: { dispose: () => void } | null = null;

    void (async () => {
      try {
        const monaco = (await import("monaco-editor")) as unknown as MonacoModule;
        if (cancelled || !editorHostRef.current) return;
        registerEdaLanguages(monaco);
        monacoRef.current = monaco;

        const instance = monaco.editor.create(editorHostRef.current, {
          value: activeTab?.content ?? "",
          language: activeTab?.language ?? "plaintext",
          theme: themeMode === "dark" ? "vs-dark" : "vs",
          automaticLayout: true,
          minimap: { enabled: variant === "main-tab" },
          fontSize: 13,
          lineNumbers: "on",
          scrollBeyondLastLine: false,
          renderLineHighlight: "all",
          wordWrap: activeTab?.language === "eda-log" ? "on" : "off",
        });

        editorRef.current = instance;

        // Ctrl+S / Cmd+S save hook
        instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          void saveFileRef.current();
        });

        contentSub = instance.onDidChangeModelContent(() => {
          if (suppressChangeRef.current) return;
          const currentPath = activePathRef.current;
          if (!currentPath) return;
          updateTabContent(currentPath, instance.getValue());
        });

        cursorSub = instance.onDidChangeCursorPosition((event) => {
          const currentPath = activePathRef.current;
          if (!currentPath) return;
          setCursorPosition(currentPath, event.position.lineNumber, event.position.column);
        });
      } catch {
        if (!cancelled) setMonacoFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      vimSessionRef.current?.dispose();
      vimSessionRef.current = null;
      contentSub?.dispose();
      cursorSub?.dispose();
      editorRef.current?.dispose();
      editorRef.current = null;
    };
    // Intentionally remount only when presentation variant or themeMode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode === variant, variant, themeMode]);

  // Toggle monaco-vim dynamically + bind `:w` Ex command + live status bar
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || viewMode !== variant) return;

    vimSessionRef.current?.dispose();
    vimSessionRef.current = null;

    if (!vimEnabled) {
      setVimModeLabel("STANDARD");
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const monacoVim = (await import("monaco-vim")) as unknown as MonacoVimModule;
        if (cancelled || !editorRef.current) return;
        monacoVim.VimMode?.Vim?.defineEx("write", "w", () => {
          void saveFileRef.current();
        });
        const session = monacoVim.initVimMode(editorRef.current, vimStatusRef.current);
        vimSessionRef.current = session;
        setVimModeLabel("-- NORMAL --");
      } catch {
        setVimModeLabel("VIM (unavailable)");
      }
    })();

    return () => {
      cancelled = true;
      vimSessionRef.current?.dispose();
      vimSessionRef.current = null;
    };
  }, [vimEnabled, viewMode, variant, setVimModeLabel]);

  // Sync active tab content, language, and deep-link line jump
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco || !activeTab) return;

    if (editor.getValue() !== activeTab.content) {
      suppressChangeRef.current = true;
      editor.setValue(activeTab.content);
      suppressChangeRef.current = false;
    }

    const model = editor.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, activeTab.language);
    }

    const line = activeTab.targetLineNumber ?? activeTab.cursorLine ?? 1;
    const col = activeTab.targetColumn ?? activeTab.cursorColumn ?? 1;
    editor.setPosition({ lineNumber: line, column: col });
    editor.revealLineInCenter(line);
    editor.focus();

    if (activeTab.targetLineNumber) {
      decorationsRef.current = editor.deltaDecorations(decorationsRef.current, [
        {
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: true,
            className: "dft-ide-deeplink-highlight",
          },
        },
      ]);
    }
  }, [
    activeTab?.path,
    activeTab?.language,
    activeTab?.targetLineNumber,
    activeTab?.targetColumn,
    activeTab?.highlightToken,
  ]);

  // Drag-to-resize handler for right-side panel
  const handleResizePointerDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (variant !== "side-panel") return;
      event.preventDefault();
      setResizing(true);
      const startX = event.clientX;
      const startWidth = sidePanelWidth;
      const onMove = (moveEvent: MouseEvent) => {
        const delta = startX - moveEvent.clientX;
        setSidePanelWidth(startWidth + delta);
      };
      const onUp = () => {
        setResizing(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [variant, sidePanelWidth, setSidePanelWidth],
  );

  if (viewMode !== variant) return null;

  const filteredFiles = fileFilter.trim()
    ? workspaceFiles.filter((f) => f.path.toLowerCase().includes(fileFilter.trim().toLowerCase()))
    : workspaceFiles;

  const isDark = themeMode === "dark";
  const bg = isDark ? "#1e1e1e" : "#ffffff";
  const surface = isDark ? "#252526" : "#f3f3f3";
  const border = isDark ? "#3c3c3c" : "#d4d4d4";
  const fg = isDark ? "#d4d4d4" : "#1e1e1e";
  const muted = isDark ? "#8b949e" : "#6b7280";

  return (
    <div
      data-testid={`monaco-vim-pane-${variant}`}
      style={{
        display: "flex",
        flexDirection: "row",
        position: "relative",
        height: "100%",
        width: variant === "side-panel" ? `${sidePanelWidth}px` : "100%",
        minWidth: variant === "side-panel" ? "320px" : undefined,
        backgroundColor: bg,
        color: fg,
        borderLeft: variant === "side-panel" ? `1px solid ${border}` : undefined,
        userSelect: resizing ? "none" : undefined,
      }}
    >
      {variant === "side-panel" ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize IDE side panel"
          onMouseDown={handleResizePointerDown}
          style={{
            width: "5px",
            cursor: "col-resize",
            backgroundColor: resizing ? "#007acc" : "transparent",
            flexShrink: 0,
          }}
        />
      ) : null}

      {variant === "main-tab" ? (
        <aside
          style={{
            width: "240px",
            borderRight: `1px solid ${border}`,
            backgroundColor: surface,
            display: "flex",
            flexDirection: "column",
            flexShrink: 0,
          }}
        >
          <div style={{ padding: "8px", borderBottom: `1px solid ${border}` }}>
            <input
              type="text"
              placeholder="Filter RTL / Tcl / Reports..."
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              style={{
                width: "100%",
                padding: "4px 8px",
                backgroundColor: bg,
                color: fg,
                border: `1px solid ${border}`,
                borderRadius: "4px",
                fontSize: "12px",
              }}
            />
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
            {filteredFiles.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => void openFile({ path: file.path, source: "explorer" })}
                style={{
                  display: "flex",
                  width: "100%",
                  justifyContent: "space-between",
                  padding: "4px 10px",
                  border: "none",
                  background: activeTab?.path === file.path ? "#094771" : "transparent",
                  color: fg,
                  textAlign: "left",
                  cursor: "pointer",
                  fontSize: "12px",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {file.path}
                </span>
                <span style={{ color: muted, fontSize: "10px", marginLeft: "6px" }}>
                  {file.kind.toUpperCase()}
                </span>
              </button>
            ))}
          </div>
        </aside>
      ) : null}

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        {/* Top toolbar + multi-file tab strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: surface,
            borderBottom: `1px solid ${border}`,
            padding: "4px 8px",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", overflowX: "auto", gap: "4px" }}>
            {tabs.length === 0 ? (
              <span style={{ color: muted, fontSize: "12px" }}>
                Click any RTL, Tcl, SDC, or report link to open in IDE
              </span>
            ) : (
              tabs.map((tab) => {
                const isActive = tab.path === activeTab?.path;
                return (
                  <div
                    key={tab.path}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "4px 8px",
                      borderRadius: "4px",
                      backgroundColor: isActive ? bg : "transparent",
                      border: `1px solid ${isActive ? border : "transparent"}`,
                      cursor: "pointer",
                      fontSize: "12px",
                    }}
                    onClick={() => setActiveTab(tab.path)}
                  >
                    <span>
                      {tab.name}
                      {tab.dirty ? " ●" : ""}
                    </span>
                    <button
                      type="button"
                      aria-label={`Close ${tab.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(tab.path);
                      }}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: muted,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setVimEnabled(!vimEnabled)}
              title="Toggle Vim keybindings (monaco-vim)"
              style={{
                padding: "3px 8px",
                fontSize: "11px",
                borderRadius: "4px",
                border: `1px solid ${border}`,
                backgroundColor: vimEnabled ? "#2ea043" : "transparent",
                color: vimEnabled ? "#ffffff" : fg,
                cursor: "pointer",
              }}
            >
              VIM: {vimEnabled ? "ON" : "OFF"}
            </button>
            <button
              type="button"
              disabled={!activeTab?.dirty || Boolean(savingPath)}
              onClick={() => void saveFile()}
              style={{
                padding: "3px 8px",
                fontSize: "11px",
                borderRadius: "4px",
                border: `1px solid ${border}`,
                backgroundColor: "transparent",
                color: fg,
                opacity: activeTab?.dirty ? 1 : 0.5,
                cursor: activeTab?.dirty ? "pointer" : "default",
              }}
            >
              {savingPath ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              onClick={toggleDockMode}
              title={
                variant === "side-panel"
                  ? "Expand IDE into full-width main tab"
                  : "Dock IDE into collapsible right-side panel"
              }
              style={{
                padding: "3px 8px",
                fontSize: "11px",
                borderRadius: "4px",
                border: `1px solid ${border}`,
                backgroundColor: "transparent",
                color: fg,
                cursor: "pointer",
              }}
            >
              {variant === "side-panel" ? "Expand Tab" : "Dock Right"}
            </button>
            {variant === "side-panel" ? (
              <button
                type="button"
                onClick={() => setViewMode("closed")}
                aria-label="Collapse IDE side panel"
                style={{
                  padding: "3px 6px",
                  fontSize: "11px",
                  borderRadius: "4px",
                  border: `1px solid ${border}`,
                  backgroundColor: "transparent",
                  color: muted,
                  cursor: "pointer",
                }}
              >
                Hide
              </button>
            ) : null}
          </div>
        </div>

        {error ? (
          <div style={{ padding: "6px 10px", backgroundColor: "#5a1d1d", color: "#fff", fontSize: "12px" }}>
            {error}
          </div>
        ) : null}

        {/* Monaco editor host (with fallback textarea if Monaco cannot boot) */}
        <div style={{ flex: 1, position: "relative", minHeight: 0 }}>
          {monacoFailed ? (
            <textarea
              aria-label="Code editor fallback"
              value={activeTab?.content ?? ""}
              onChange={(e) => {
                if (activeTab) updateTabContent(activeTab.path, e.target.value);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void saveFile();
                }
              }}
              style={{
                width: "100%",
                height: "100%",
                resize: "none",
                border: "none",
                padding: "12px",
                fontFamily: "monospace",
                fontSize: "13px",
                backgroundColor: bg,
                color: fg,
              }}
            />
          ) : (
            <div ref={editorHostRef} style={{ width: "100%", height: "100%" }} />
          )}
        </div>

        {/* Live Vim + Cursor + Language Status Bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "3px 10px",
            fontSize: "11px",
            backgroundColor: "#007acc",
            color: "#ffffff",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div ref={vimStatusRef} data-testid="monaco-vim-statusbar">
              {vimEnabled ? vimModeLabel : "STANDARD"}
            </div>
            {loadingPath ? <span>Loading {loadingPath}...</span> : null}
            {lastSavedAt ? <span>Saved</span> : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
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
      </div>
    </div>
  );
}
