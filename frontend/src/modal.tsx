import {
  useWorkspace,
  useWorkspacePane,
  useWorkspaceSignal,
  WorkspaceTabStrip,
} from "./workspace-tabs";
import { lockBody } from "./body-lock";
import { useLayoutEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

export function Modal({
  title,
  children,
  onClose,
  busy = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pane = useWorkspacePane();
  const workspace = useWorkspace();
  const active = pane?.active ?? true;
  const [dirty, setDirty] = useState(false);
  const touched = useRef(false),
    baseline = useRef(""),
    frame = useRef(0);
  const snapshot = () =>
    JSON.stringify(
      Array.from(
        dialog.current?.querySelectorAll<
          HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        >("input,textarea,select") ?? [],
      )
        .filter(
          (input) =>
            !input.closest(
              ".workspace-tabs,.assistant-panel,.search-options,.multi-filter-popup",
            ) &&
            !(
              input instanceof HTMLInputElement &&
              (input.type === "hidden" || input.readOnly)
            ),
        )
        .map((input) => [
          input.tagName + ":" + input.getAttribute("type"),
          input instanceof HTMLInputElement &&
          ["checkbox", "radio"].includes(input.type)
            ? input.checked
            : (input.getAttribute("data-selected-value") ?? input.value),
        ]),
    );
  const check = () => {
    const current = snapshot();
    if (!touched.current) baseline.current = current;
    setDirty(current !== baseline.current);
  };
  const schedule = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(check);
  };
  const edited = () => {
    touched.current = true;
    schedule();
  };
  useLayoutEffect(() => {
    check();
    const element = dialog.current;
    if (!element) return;
    const observer = new MutationObserver(schedule);
    observer.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["value", "checked", "data-selected-value"],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);
  useWorkspaceSignal(dirty, busy);

  useLayoutEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const unlock = lockBody();
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      unlock();
      if (previous?.isConnected && !previous.closest("[hidden]"))
        previous.focus();
    };
  }, [active]);

  return (
    <dialog
      ref={dialog}
      className="form-modal"
      aria-labelledby={titleId}
      onInputCapture={edited}
      onChangeCapture={edited}
      onClickCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('.search-select [role="option"]')
        )
          edited();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="modal-header">
        <h2 id={titleId}>{title}</h2>
        {pane && workspace?.tabs.length === 1 && <WorkspaceTabStrip compact />}
        <button
          type="button"
          aria-label="Fechar"
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {pane && workspace && workspace.tabs.length > 1 && (
        <WorkspaceTabStrip compact />
      )}
      {children}
    </dialog>
  );
}
