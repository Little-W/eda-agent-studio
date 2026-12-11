import { useCallback, useRef, useState } from "react";

export const templateSaveTimeout = 12_000;

export function useCanvasSaveGuard({ confirm, dirty, currentKind }, dispatch, toastError) {
  const request = useRef(null);
  const [save, setSave] = useState(null);

  const guard = useCallback(
    (proceed) => {
      if (dirty) dispatch({ type: "CONFIRM_SET", confirm: { kind: "unsaved", proceed } });
      else proceed();
    },
    [dirty, dispatch],
  );
  function close(dialog) {
    dispatch({ type: "CONFIRM_CLOSE", confirm: dialog });
  }
  function cancel() {
    const pending = request.current;
    if (pending && pending.confirm === confirm) {
      if (!pending.controller) return;
      request.current = null;
      pending.controller.abort();
      setSave(null);
    }
    close(confirm);
  }
  function discardAndProceed() {
    if (confirm?.kind !== "unsaved" || confirm === request.current?.confirm) return;
    close(confirm);
    confirm.proceed();
  }
  async function saveAndProceed(persist) {
    if (confirm?.kind !== "unsaved" || request.current) return;
    const controller = currentKind === "flowTemplate" ? new AbortController() : null;
    const attempt = { confirm, controller };
    request.current = attempt;
    setSave({ confirm, phase: "saving" });
    const timeout = controller && setTimeout(() => controller.abort(), templateSaveTimeout);
    let proceeded = false;
    const proceed = () => {
      if (proceeded || controller?.signal.aborted) return;
      proceeded = true;
      close(confirm);
      confirm.proceed();
    };
    try {
      const saved = await persist(proceed, controller?.signal);
      if (saved != null) proceed();
    } catch (error) {
      if (!controller?.signal.aborted) toastError(error);
    } finally {
      if (timeout) clearTimeout(timeout);
      if (request.current === attempt) {
        request.current = null;
        setSave(proceeded ? null : { confirm, phase: "failed" });
      }
    }
  }
  return {
    guard,
    cancel,
    discardAndProceed,
    saveAndProceed,
    saving: save?.confirm === confirm && save?.phase === "saving",
    canStopWaiting: request.current?.confirm === confirm && Boolean(request.current?.controller),
    failed: save?.confirm === confirm && save?.phase === "failed",
  };
}
