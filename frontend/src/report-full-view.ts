import { useWorkspaceActive } from "./workspace-tabs";
import { lockBody } from "./body-lock";
import { useEffect, type RefObject } from "react";

export function useReportFullView(
  ref: RefObject<HTMLElement | null>,
  fullView: boolean,
  setFullView: (value: boolean) => void,
  bodyClass: string,
  toggleSelector: string,
) {
  const active = useWorkspaceActive();
  useEffect(() => {
    if (!fullView || !active) return;
    const section = ref.current;
    if (!section) return;
    const unlock = lockBody();
    const previousFocus = document.activeElement as HTMLElement | null;

    document.body.classList.add(bodyClass);
    section.querySelector<HTMLElement>(toggleSelector)?.focus();
    function keydown(event: KeyboardEvent) {
      // Native dialogs own Escape and focus while an agenda action is being reviewed.
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        setFullView(false);
      }
      if (event.key === "Tab") {
        const roots = [
          section!,
          ...document.querySelectorAll<HTMLElement>(".assistant-panel"),
        ];
        const items = roots
          .flatMap((root) =>
            Array.from(
              root.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
              ),
            ),
          )
          .filter((el) => el.getClientRects().length > 0);
        const first = items[0],
          last = items[items.length - 1];
        const inside = roots.some((root) =>
          root.contains(document.activeElement),
        );
        if (event.shiftKey && (document.activeElement === first || !inside)) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !inside)
        ) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      unlock();
      document.body.classList.remove(bodyClass);
      previousFocus?.focus();
    };
  }, [fullView, active, ref, setFullView, bodyClass, toggleSelector]);
}
