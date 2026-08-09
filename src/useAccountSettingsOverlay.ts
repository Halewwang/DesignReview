import { useCallback, useEffect, useRef } from "react";

type CloseOptions = { restoreFocus?: boolean };

export function useAccountSettingsOverlay(open: boolean, onOpenChange: (open: boolean) => void) {
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(true);
  const wasOpenRef = useRef(false);

  const close = useCallback((options: CloseOptions = {}) => {
    restoreFocusRef.current = options.restoreFocus ?? true;
    onOpenChange(false);
  }, [onOpenChange]);

  const openFrom = useCallback((trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    restoreFocusRef.current = true;
    onOpenChange(true);
  }, [onOpenChange]);

  const toggleFrom = useCallback((trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    if (open) close();
    else openFrom(trigger);
  }, [close, open, openFrom]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;

    const updatePosition = () => {
      const triggerRect = trigger.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const gap = 12;
      const margin = 12;
      const preferredLeft = triggerRect.right + gap;
      const fallbackLeft = triggerRect.left - panelRect.width - gap;
      const left = preferredLeft + panelRect.width <= window.innerWidth - margin
        ? preferredLeft
        : Math.max(margin, fallbackLeft);
      const top = Math.min(
        Math.max(margin, triggerRect.bottom - panelRect.height),
        Math.max(margin, window.innerHeight - panelRect.height - margin)
      );
      panel.style.setProperty("--account-settings-left", `${Math.round(left)}px`);
      panel.style.setProperty("--account-settings-top", `${Math.round(top)}px`);
    };

    panel.querySelector<HTMLElement>(
      "button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
    )?.focus();
    updatePosition();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointerDown = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (panel.contains(target) || target.closest("[data-account-settings-trigger]")) return;
      close();
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [close, open]);

  useEffect(() => {
    if (wasOpenRef.current && !open && restoreFocusRef.current) triggerRef.current?.focus();
    wasOpenRef.current = open;
  }, [open]);

  return { panelRef, toggleFrom, close };
}
