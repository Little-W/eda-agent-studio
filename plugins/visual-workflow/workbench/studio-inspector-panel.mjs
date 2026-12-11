import { useRef, useState, useSyncExternalStore } from "react";

const compactViewport = window.matchMedia("(max-width: 760px)");
const subscribe = (notify) => {
  compactViewport.addEventListener("change", notify);
  return () => compactViewport.removeEventListener("change", notify);
};
const compactSnapshot = () => compactViewport.matches;

export function useInspectorPanel({
  state,
  inspectorOpen,
  mobilePane,
  setMobilePane,
  selectEditor,
}) {
  const compact = useSyncExternalStore(subscribe, compactSnapshot);
  const [collapsedEditor, setCollapsedEditor] = useState(null);
  const toggleRef = useRef(null);
  const active = state.libTab !== "team";
  const visible =
    active &&
    (compact ? mobilePane === "properties" : inspectorOpen && state.editor !== collapsedEditor);
  const available = active && Boolean(compact || inspectorOpen || state.currentId);

  const close = () => {
    toggleRef.current?.focus();
    setCollapsedEditor(state.editor);
    setMobilePane("canvas");
  };
  const show = () => {
    if (!inspectorOpen && state.currentId && state.currentKind) {
      selectEditor({ source: state.currentKind, id: state.currentId });
    }
    setCollapsedEditor(null);
    setMobilePane("properties");
  };

  return { toggleRef, visible, available, show, close, toggle: visible ? close : show };
}
