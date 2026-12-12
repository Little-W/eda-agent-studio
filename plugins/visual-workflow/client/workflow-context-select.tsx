import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

interface PickerGroup {
  id: string;
  label: string;
  detail?: string;
}

export interface WorkflowPickerOption {
  value: string;
  label: string;
  display?: string;
  detail?: string;
  group?: PickerGroup;
}

const pickerCss = `
@keyframes wf-settings-enter { from {opacity:0;transform:translateY(-4px)} to {opacity:1;transform:translateY(0)} }
@media(prefers-reduced-motion:no-preference){#workflow-inline-settings{animation:wf-settings-enter 150ms ease-out}}
.vw-context-picker {
  position: relative;
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  color: var(--vw-foreground);
  font-size: 13px;
  line-height: 1.35;
}
.vw-context-picker[data-kind="project"] { max-width: min(300px, 100%); }
.vw-context-picker[data-kind="workspace"] { max-width: min(320px, 100%); }
.vw-context-picker[data-kind="conversation"] { max-width: min(540px, 100%); }
.vw-context-picker[data-appearance="toolbar"] { max-width: min(165px, 100%); }
.vw-context-picker[data-appearance="toolbar"] .vw-picker-button { min-height: var(--vw-toolbar-height); border-radius: 7px; }
.vw-context-picker[data-compact="true"][data-appearance="toolbar"]:not([data-kind="sort"]) .vw-picker-button { gap: 3px; padding-inline: 6px; }
.vw-context-picker[data-compact="true"][data-appearance="toolbar"]:not([data-kind="sort"]) .vw-picker-label { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); }
.vw-context-picker[data-appearance="quiet"] .vw-picker-button { border-color: transparent; border-radius: 7px; background: transparent; }
.vw-context-picker[data-appearance="quiet"] .vw-picker-button:hover,
.vw-context-picker[data-appearance="quiet"] .vw-picker-button[aria-expanded="true"] { background: var(--vw-hover); }
.vw-context-picker:not([data-appearance="default"]) .vw-picker-button:focus-visible { outline: 1px solid var(--vw-accent); outline-offset: 1px; }
.vw-picker-caption { flex: none; white-space: nowrap; font-size: 12px; color:var(--vw-muted); }
@media(max-width:600px){.vw-context-picker[data-compact="true"] .vw-picker-caption { display:none; }}
@media(prefers-reduced-motion:no-preference) {
  .vw-picker-menu { animation:wf-settings-enter 140ms ease-out; }
  .vw-picker-button>svg:last-child {transition:transform .15s ease;}
  .vw-picker-button[aria-expanded=true]>svg:last-child {transform:rotate(180deg);}
}
.vw-picker-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  min-height: var(--vw-control-height);
  padding: 3px 9px;
  border: 1px solid var(--vw-border);
  border-radius: 7px;
  color: var(--vw-foreground);
  background: var(--vw-surface);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.vw-picker-button:hover, .vw-picker-button[aria-expanded="true"] { background: var(--vw-hover); }
.vw-picker-button:focus-visible { outline: 2px solid var(--vw-accent); outline-offset: 2px; }
.vw-picker-label { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.vw-picker-button svg, .vw-picker-option svg { flex: none; color: var(--vw-muted); }
.vw-picker-menu {
  position: fixed;
  inset: auto;
  z-index: 1200;
  box-sizing: border-box;
  overflow: auto;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--vw-border);
  border-radius: 10px;
  background: var(--vw-menu);
  color: var(--vw-foreground);
  box-shadow: 0 6px 22px rgb(0 0 0 / 20%);
  font: inherit;
  font-size: 13px;
  scrollbar-width: thin;
}
.vw-picker-group + .vw-picker-group { margin-top: 4px; border-top: 1px solid var(--vw-border); padding-top: 4px; }
.vw-picker-group-title { padding: 5px 8px 3px; font-weight: 600; color: var(--vw-muted); overflow-wrap: anywhere; }
.vw-picker-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: var(--vw-control-height);
  box-sizing: border-box;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.vw-context-picker:not([data-appearance="default"]) .vw-picker-option { min-height: var(--vw-toolbar-height); }
.vw-context-picker:not([data-appearance="default"]) .vw-picker-option > span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.vw-context-picker:not([data-appearance="default"]) .vw-picker-menu { box-shadow: 0 7px 22px rgb(0 0 0 / 14%); }
.vw-picker-option[data-highlighted="true"] { background: var(--vw-hover); }
.vw-picker-option[aria-selected="true"] svg { color: var(--vw-accent); }
.vw-picker-detail { display: block; color: var(--vw-muted); font-size: 11px; font-weight: normal; }
`;

export function WorkflowPickerStyle() {
  return <style>{pickerCss}</style>;
}

function Glyph({ check = false }: { check?: boolean }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={check ? "m5 12 4 4L19 6" : "m6 9 6 6 6-6"} />
    </svg>
  );
}

function positionMenu(anchor: HTMLElement, menu: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(Math.max(260, rect.width), window.innerWidth - 16);
  const below = window.innerHeight - rect.bottom - 12;
  const above = rect.top - 12;
  const openAbove = below < 180 && above > below;
  Object.assign(menu.style, {
    width: `${width}px`,
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
    top: openAbove ? "auto" : `${rect.bottom + 4}px`,
    bottom: openAbove ? `${window.innerHeight - rect.top + 4}px` : "auto",
    maxHeight: `${Math.max(40, Math.min(360, openAbove ? above : below))}px`,
  });
}

function optionGroups(options: readonly WorkflowPickerOption[]) {
  const groups = new Map<string, { header?: PickerGroup; entries: WorkflowPickerOption[] }>();
  for (const option of options) {
    const key = option.group?.id ?? "";
    const existing = groups.get(key);
    if (existing) existing.entries.push(option);
    else groups.set(key, { header: option.group, entries: [option] });
  }
  return [...groups.values()];
}

function navigatedIndex(key: string, index: number, count: number) {
  if (!count) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index + count - 1) % count;
  return null;
}

function indexFromTarget(target: EventTarget | null) {
  const option = target instanceof Element ? target.closest<HTMLElement>("[data-vw-option]") : null;
  return option ? Number(option.dataset.vwOption) : null;
}

function pickerLabel(
  countOnly: boolean,
  label: string,
  choice: WorkflowPickerOption | undefined,
  count: number,
) {
  if (countOnly) return count ? `${label} · ${count}` : label;
  return choice?.display ?? choice?.label ?? label;
}

function isChecked(value: string, current: boolean, selected: readonly string[] | undefined) {
  if (!selected) return current;
  return value ? selected.includes(value) : !selected.length;
}

export function WorkflowContextSelect({
  kind,
  appearance = "default",
  icon,
  label,
  selectedValues,
  value,
  options,
  onChange,
  colors,
  compact,
}: {
  kind: "project" | "conversation" | "workspace" | "agent" | "label" | "sort";
  appearance?: "default" | "quiet" | "toolbar";
  icon?: string;
  selectedValues?: readonly string[];
  label: string;
  value: string;
  options: readonly WorkflowPickerOption[];
  onChange(value: string): void;
  colors: PluginScreenProps["theme"]["colors"];
  compact: boolean;
}) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const prefix = useRef({ text: "", time: 0 });
  const groups = useMemo(() => optionGroups(options), [options]);
  const rows = useMemo(() => groups.flatMap(({ entries }) => entries), [groups]);
  const indexes = useMemo(() => new Map(rows.map((row, index) => [row.value, index])), [rows]);
  const selected = rows.findIndex((row) => row.value === value);
  const choice = rows[selected];
  const displayed = pickerLabel(
    appearance === "toolbar" && kind !== "sort",
    label,
    choice,
    selectedValues?.length ?? Number(Boolean(value)),
  );
  const style = useMemo(
    () =>
      ({
        "--vw-foreground": colors.foreground,
        "--vw-muted": colors.foregroundMuted,
        "--vw-surface": colors.surface0,
        "--vw-menu": appearance === "default" ? colors.surface0 : colors.surface1,
        "--vw-hover": colors.surface2,
        "--vw-border": colors.border,
        "--vw-accent": colors.accent,
        "--vw-control-height": compact ? "44px" : "32px",
        "--vw-toolbar-height": compact ? "36px" : "30px",
      }) as CSSProperties,
    [appearance, colors, compact],
  );

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const menu = list.current;
    if (!open || !anchor || !menu) return;
    if (typeof menu.showPopover === "function") {
      menu.setAttribute("popover", "manual");
      menu.showPopover();
    }
    const reposition = () => positionMenu(anchor, menu);
    reposition();
    const dismiss = (event: globalThis.PointerEvent) => {
      if (
        event.target instanceof Node &&
        !anchor.contains(event.target) &&
        !menu.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      if (typeof menu.hidePopover === "function") menu.hidePopover();
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const show = useCallback(() => {
    prefix.current = { text: "", time: 0 };
    setActive(Math.max(0, selected));
    setOpen(true);
  }, [selected]);

  const toggle = useCallback(() => {
    if (open) setOpen(false);
    else show();
  }, [open, show]);

  const choose = useCallback(
    (index: number) => {
      const option = rows[index];
      if (!option) return;
      if (selectedValues || option.value !== value) onChange(option.value);
      if (!selectedValues || !option.value) setOpen(false);
      trigger.current?.focus();
    },
    [rows, value, onChange, selectedValues],
  );

  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      const { key } = event;
      if (key === "Tab") {
        setOpen(false);
        return;
      }
      if (key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
      if (key.length === 1 && key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const now = Date.now();
        const term = (
          (open && now - prefix.current.time < 800 ? prefix.current.text : "") + key
        ).toLocaleLowerCase();
        const match = rows.findIndex((row) => row.label.toLocaleLowerCase().startsWith(term));
        if (!open) show();
        prefix.current = { time: now, text: term };
        if (match >= 0) setActive(match);
        return;
      }
      const index = navigatedIndex(key, active, rows.length);
      if (index !== null) {
        event.preventDefault();
        if (open) setActive(index);
        else show();
        return;
      }
      if (open && (key === "Enter" || key === " ")) {
        event.preventDefault();
        choose(active);
      }
    },
    [open, active, rows, show, choose],
  );

  const hover = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const index = indexFromTarget(event.target);
    if (index !== null) setActive(index);
  }, []);
  const click = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const index = indexFromTarget(event.target);
      if (index !== null) choose(index);
    },
    [choose],
  );
  const preventFocusChange = useCallback(
    (event: MouseEvent<HTMLDivElement>) => event.preventDefault(),
    [],
  );

  return (
    <div
      className="vw-context-picker"
      data-kind={kind}
      data-appearance={appearance}
      data-compact={compact}
      data-testid={`workflow-${kind}-select`}
      style={style}
    >
      {appearance === "default" && <span className="vw-picker-caption">{label}</span>}
      <button
        ref={trigger}
        type="button"
        className="vw-picker-button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        title={choice?.detail ? `${choice.label} · ${choice.detail}` : (choice?.label ?? displayed)}
        onClick={toggle}
        onKeyDown={handleKey}
        disabled={!rows.length}
      >
        {icon && <Icon name={icon} size={14} color={colors.foregroundMuted} />}
        <span className="vw-picker-label">{displayed}</span>
        <Glyph />
      </button>
      {open ? (
        <div
          ref={list}
          id={listId}
          className="vw-picker-menu"
          role="listbox"
          aria-label={label}
          aria-multiselectable={selectedValues ? true : undefined}
          onClick={click}
          onPointerMove={hover}
          onMouseDown={preventFocusChange}
        >
          {groups.map(({ header, entries }) => (
            <div
              key={header?.id ?? ""}
              className="vw-picker-group"
              role={header ? "group" : "presentation"}
              aria-label={header?.label}
            >
              {header ? (
                <div className="vw-picker-group-title" aria-hidden="true">
                  {header.label}
                  {header.detail ? <span className="vw-picker-detail">{header.detail}</span> : null}
                </div>
              ) : null}
              {entries.map((option) => {
                const index = indexes.get(option.value)!;
                const checked = isChecked(option.value, index === selected, selectedValues);
                return (
                  <div
                    key={option.value}
                    id={`${listId}-${index}`}
                    role="option"
                    className="vw-picker-option"
                    data-vw-option={index}
                    data-highlighted={index === active}
                    aria-selected={checked}
                    title={option.detail ?? option.label}
                  >
                    <span>
                      {option.label}
                      {option.detail ? (
                        <span className="vw-picker-detail">{option.detail}</span>
                      ) : null}
                    </span>
                    {checked ? <Glyph check /> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
