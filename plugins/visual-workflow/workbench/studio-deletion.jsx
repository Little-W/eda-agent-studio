import React, { useCallback, useEffect, useRef, useState } from "react";
import { isBuiltinTemplate } from "../shared/builtin-templates.ts";
import { deleteDocuments } from "../shared/delete-documents.ts";

const endpoints = {
  workflow: "deleteWorkflow",
  service: "deleteService",
  flowTemplate: "deleteFlowTemplate",
};
const active = new Set(["running", "paused", "permission", "question", "interrupted"]);

export function instanceKey(item) {
  return JSON.stringify([item.sessionId, item.id]);
}

function protectedItem(kind, item) {
  if (kind === "flowTemplate") return isBuiltinTemplate(item.id);
  return item.readOnly || active.has(item.runStatus) || active.has(item.status);
}

export function deletionBlock(state, copy) {
  const kind = state.editor?.source;
  if (!["flowTemplate", "workflow", "service"].includes(kind)) return null;
  const zh = copy.language === "zh";
  if (kind === "flowTemplate") {
    if (!isBuiltinTemplate(state.editor.id)) return null;
    return zh ? "内置工作流模板无法删除。" : "Built-in templates cannot be deleted.";
  }
  const rows = kind === "service" ? state.services : state.workflows;
  const item = rows.find((row) => row.id === state.currentId);
  if (!item) return null;
  const activeRun = state.activeRuns.some(
    (run) => run.flowId === item.id && run.sessionId === item.sessionId,
  );
  if (state.paseoRun) return zh ? "运行记录为只读。" : "The run snapshot is read-only.";
  if (activeRun || protectedItem(kind, item))
    return zh ? "请先结束运行，再删除实例。" : "Stop the run before deleting this instance.";
  return null;
}

export function requestDeletion(dispatch, kind, items, onResult) {
  const documents = items.map(({ id, name, sessionId, revision, _draft }) => ({
    id,
    name,
    sessionId,
    revision,
    draft: _draft === true,
  }));
  if (documents.length)
    dispatch({
      type: "CONFIRM_SET",
      confirm: { kind: "deleteDocuments", target: kind, documents, onResult },
    });
}

export function useDocumentSelection(props, sections) {
  const scope = JSON.stringify([
    props.mode,
    props.currentSessionId,
    props.workspaceId,
    props.libTab,
    props.librarySource,
    props.libSearch,
  ]);
  const [selection, setSelection] = useState(null);
  useEffect(() => setSelection(null), [scope]);
  const section =
    selection?.scope === scope && sections.find((item) => item.key === selection.section);
  const templates = section?.key === "flowTemplates";
  const instanceKind = props.mode === "mode2" ? "service" : "workflow";
  const kind = templates ? "flowTemplate" : instanceKind;
  const keyOf = templates ? (item) => item.id : instanceKey;
  const items = new Map();
  const eligible = new Set();
  if (section) {
    const visible = new Set(section.cards.map((card) => card.key));
    for (const item of templates ? props.flowTemplates : props.workflows) {
      const key = keyOf(item);
      if (!visible.has(key)) continue;
      items.set(key, item);
      if (templates || !protectedItem(kind, item)) eligible.add(key);
    }
  }
  const checked = new Set(selection?.keys.filter((key) => eligible.has(key)));
  const selected = [...checked].map((key) => items.get(key));
  const removable = selected.filter((item) => !protectedItem(kind, item));
  const update = (keys) => setSelection({ scope, section: section.key, keys });
  const close = () => setSelection(null);
  return {
    templates,
    checked,
    eligible,
    selected,
    removable,
    active: (key) => section?.key === key,
    enter: (key) => setSelection({ scope, section: key, keys: [] }),
    close,
    toggle: (key) =>
      update(checked.has(key) ? [...checked].filter((k) => k !== key) : [...checked, key]),
    selectAll: () => update(checked.size === eligible.size ? [] : [...eligible]),
    remove: () =>
      props.onDeleteDocuments(kind, removable, (failed) => {
        if (failed.length) update(failed.map(keyOf));
        else close();
      }),
    exportSelected: () => {
      props.onExportFlowTemplates(selected.map((item) => item.id));
      close();
    },
  };
}

export function DocumentActions({ section, selection, copy }) {
  const enter = useCallback(() => selection.enter(section.key), [selection, section.key]);
  if (!["instances", "flowTemplates"].includes(section.key)) return null;
  const zh = copy.language === "zh";
  const choosing = selection.active(section.key);
  if (!choosing && !section.cards.length) return null;
  const { selected, eligible, removable } = selection;
  const all = eligible.size > 0 && eligible.size === selected.length;
  const toggleLabel = zh ? "多选" : "Select";
  const cancelLabel = zh ? "取消" : "Cancel";
  const clearLabel = zh ? "取消全选" : "Clear";
  const allLabel = zh ? "全选" : "Select all";
  return (
    <>
      <button
        type="button"
        className="wf-template-batch__action paseo-select-mode"
        aria-pressed={choosing}
        onClick={choosing ? selection.close : enter}
      >
        {choosing ? cancelLabel : toggleLabel}
      </button>
      {choosing && (
        <div className="paseo-document-actions" role="group" aria-label={section.title}>
          <button type="button" disabled={!eligible.size} onClick={selection.selectAll}>
            {all ? clearLabel : allLabel}
          </button>
          {selection.templates && (
            <button type="button" disabled={!selected.length} onClick={selection.exportSelected}>
              {zh ? "导出" : "Export"} ({selected.length})
            </button>
          )}
          <button
            type="button"
            className="is-danger"
            disabled={!removable.length}
            onClick={selection.remove}
          >
            {zh ? "删除" : "Delete"} ({removable.length})
          </button>
          {selected.length > removable.length && (
            <small>
              {zh ? "内置模板仅参与导出。" : "Built-in templates are selected for export only."}
            </small>
          )}
          {eligible.size < section.cards.length && (
            <small>
              {zh
                ? "运行中和只读的实例无法删除。"
                : "Active and read-only instances are protected."}
            </small>
          )}
        </div>
      )}
    </>
  );
}

function isCurrent(state, kind, item) {
  if (state.currentKind !== kind || state.currentId !== item.id) return false;
  if (kind === "flowTemplate") return true;
  const rows = kind === "service" ? state.services : state.workflows;
  return rows.find((row) => row.id === item.id)?.sessionId === item.sessionId;
}

export function afterDeletion(state, kind, item, reduce) {
  const field = { workflow: "workflows", service: "services", flowTemplate: "flowTemplates" }[kind];
  const rows = state[field].filter(
    (row) => row.id !== item.id || (kind !== "flowTemplate" && row.sessionId !== item.sessionId),
  );
  const next = { ...state, [field]: rows };
  return isCurrent(state, kind, item) ? reduce(next, { type: "CLEAR_CANVAS" }) : next;
}

export function WorkflowDeleteDialog({
  Modal,
  copy,
  state,
  remote,
  dispatch,
  toast,
  conversations,
}) {
  const titles = new Map(conversations.map((item) => [item.id, item.title]));
  const { confirm } = state;
  const { documents, target, onResult } = confirm;
  const zh = copy.language === "zh";
  const [failed, setFailed] = useState([]);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const remaining = failed.length ? failed.map((entry) => entry.document) : documents;
  const count = remaining.length;
  const templates = target === "flowTemplate";
  const title = zh
    ? "删除 " + count + " 个工作流" + (templates ? "模板" : "实例") + "？"
    : "Delete " +
      count +
      " workflow " +
      (templates ? "template" : "instance") +
      (count === 1 ? "?" : "s?");
  const close = useCallback(() => {
    if (!locked.current) dispatch({ type: "CONFIRM_CLOSE", confirm });
  }, [dispatch, confirm]);
  const remove = useCallback(async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    const failures = await deleteDocuments(remaining, async (item) => {
      if (!item.draft) {
        const { id, sessionId, revision } = item;
        const result = await remote.call(endpoints[target], { id, sessionId, revision });
        if (!result?.deleted)
          throw new Error(zh ? "请刷新列表后重试。" : "Refresh the list and try again.");
      }
      dispatch({ type: "DOCUMENT_DELETED", target, item });
    });
    locked.current = false;
    setBusy(false);
    onResult?.(failures.map((entry) => entry.document));
    if (failures.length) {
      setFailed(failures);
    } else {
      close();
      toast("success", copy.toastDeleted);
    }
  }, [remaining, remote, target, dispatch, onResult, close, toast, copy, zh]);
  const templateHint = zh
    ? "删除后无法撤销。已有实例和运行记录会保留。"
    : "This cannot be undone. Existing instances and runs will be kept.";
  const instanceHint = zh
    ? "删除后无法撤销。已有运行记录会保留。"
    : "This cannot be undone. Run history will be kept.";
  let submit = zh ? "确认删除" : "Confirm deletion";
  if (failed.length) submit = zh ? "重试删除" : "Retry deletion";
  if (busy) submit = zh ? "正在删除…" : "Deleting…";
  return (
    <Modal
      className="wf-confirm"
      backdropClassName="wf-confirm-backdrop"
      label={title}
      onClose={close}
    >
      <h3>{title}</h3>
      <p>{templates ? templateHint : instanceHint}</p>
      {failed.length > 0 && (
        <p role="alert" className="paseo-delete-error">
          {zh
            ? "已删除 " + (documents.length - count) + " 个，以下 " + count + " 个未能删除。"
            : documents.length - count + " deleted. " + count + " failed."}
        </p>
      )}
      <ul className="paseo-delete-list">
        {remaining.map((item, index) => (
          <li key={instanceKey(item)}>
            <strong>{item.name || item.id}</strong>
            {item.sessionId && (
              <small title={item.sessionId}>{titles.get(item.sessionId) || item.sessionId}</small>
            )}
            {(item.draft || (state.dirty && isCurrent(state, target, item))) && (
              <small>{zh ? "未保存的修改将丢失。" : "Unsaved changes will be lost."}</small>
            )}
            {failed[index] && <small className="paseo-delete-error">{failed[index].error}</small>}
          </li>
        ))}
      </ul>
      <div className="wf-confirm__actions">
        <button type="button" className="wf-btn" disabled={busy} onClick={close}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button type="button" className="wf-btn is-danger" disabled={busy} onClick={remove}>
          {submit}
        </button>
      </div>
    </Modal>
  );
}
