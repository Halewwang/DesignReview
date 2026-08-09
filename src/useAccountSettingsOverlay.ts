import { useCallback, useEffect, useRef } from "react";

type CloseOptions = { restoreFocus?: boolean };

export function useAccountSettingsOverlay(open: boolean, onOpenChange: (open: boolean) => void) {
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const registeredTriggersRef = useRef<{
    desktop: HTMLButtonElement | null;
    mobile: HTMLButtonElement | null;
  }>({ desktop: null, mobile: null });
  const restoreFocusRef = useRef(true);
  const wasOpenRef = useRef(false);

  const desktopTriggerRef = useCallback((trigger: HTMLButtonElement | null) => {
    registeredTriggersRef.current.desktop = trigger;
  }, []);

  const mobileTriggerRef = useCallback((trigger: HTMLButtonElement | null) => {
    registeredTriggersRef.current.mobile = trigger;
  }, []);

  const currentVisibleTrigger = useCallback(() => {
    const activeTrigger = triggerRef.current;
    if (activeTrigger && isEffectivelyVisible(activeTrigger)) return activeTrigger;
    const registeredTriggers = Object.values(registeredTriggersRef.current);
    return registeredTriggers.find((trigger) => trigger && isEffectivelyVisible(trigger))
      ?? activeTrigger
      ?? registeredTriggers.find((trigger) => trigger)
      ?? null;
  }, []);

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
    if (!panel || !currentVisibleTrigger()) return;

    const updatePosition = () => {
      const trigger = currentVisibleTrigger();
      if (!trigger) return;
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
      const registeredTriggers = [triggerRef.current, ...Object.values(registeredTriggersRef.current)];
      if (panel.contains(target) || registeredTriggers.some((trigger) => trigger?.contains(target))) return;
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
  }, [close, currentVisibleTrigger, open]);

  useEffect(() => {
    if (wasOpenRef.current && !open && restoreFocusRef.current) currentVisibleTrigger()?.focus();
    wasOpenRef.current = open;
  }, [currentVisibleTrigger, open]);

  return { panelRef, desktopTriggerRef, mobileTriggerRef, toggleFrom, close };
}

function isEffectivelyVisible(element: HTMLElement) {
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  }
  return true;
}
