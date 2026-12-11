"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { IconButton } from "./Button";
import { Icon } from "./icons/Icon";
import { cx, TONE_HAIRLINE, TONE_TEXT } from "./styles";

export type ToastTone = "neutral" | "info" | "good" | "warn" | "bad";

const TONE_ICON: Record<ToastTone, React.ReactNode> = {
  neutral: <Icon name="info" size="md" />,
  info: <Icon name="info" size="md" />,
  good: <Icon name="success" size="md" />,
  warn: <Icon name="warning" size="md" />,
  bad: <Icon name="error" size="md" />,
};

/** Whether the user has enabled prefers-reduced-motion: reduce (guarded for SSR and older environments) */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface ToastProps {
  /** Tone by icon and hairline, never by fill */
  tone?: ToastTone;
  /** Replaces the tone's own icon */
  icon?: React.ReactNode;
  /** One line */
  children: React.ReactNode;
  /** An action at the end ("Undo"), a small ghost `Button` */
  action?: React.ReactNode;
  /** Renders a keyboard-focusable dismiss IconButton and enables Escape dismissal when focus is inside */
  onDismiss?: () => void;
  /** Accessible label for the dismiss button (defaults to localized "Dismiss notification") */
  dismissLabel?: string;
  /** Called when pointer hover or keyboard focus enters the toast */
  onPause?: () => void;
  /** Called when both pointer hover and keyboard focus have left the toast */
  onResume?: () => void;
  className?: string;
}

/** One toast: a pill with an icon, one line, optional action, and optional dismiss button */
export function Toast({
  tone = "neutral",
  icon,
  children,
  action,
  onDismiss,
  dismissLabel,
  onPause,
  onResume,
  className,
}: ToastProps) {
  const tx = useTranslations("common.toast");
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const hasTrailing = Boolean(action || onDismiss);

  return (
    <div
      data-toast=""
      onPointerEnter={() => {
        if (!hoveredRef.current) {
          hoveredRef.current = true;
          if (!focusedRef.current) onPause?.();
        }
      }}
      onPointerLeave={() => {
        if (hoveredRef.current) {
          hoveredRef.current = false;
          if (!focusedRef.current) onResume?.();
        }
      }}
      onFocus={() => {
        if (!focusedRef.current) {
          focusedRef.current = true;
          if (!hoveredRef.current) onPause?.();
        }
      }}
      onBlur={(e) => {
        if (focusedRef.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          focusedRef.current = false;
          if (!hoveredRef.current) onResume?.();
        }
      }}
      onKeyDown={(e) => {
        if (onDismiss && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDismiss();
        }
      }}
      className={cx(
        "lc-toast-in pointer-events-auto flex min-h-11 max-w-full items-center gap-2.5 rounded-full bg-lc-carbon/95 py-1.5 ps-3.5 shadow-lc-pop",
        hasTrailing ? "pe-1.5" : "pe-5",
        TONE_HAIRLINE[tone],
        className,
      )}
    >
      <span aria-hidden className={cx("inline-flex shrink-0", TONE_TEXT[tone])}>
        {icon ?? TONE_ICON[tone]}
      </span>
      <span className="min-w-0 text-[14px] leading-snug font-semibold text-lc-chalk">{children}</span>
      {hasTrailing ? (
        <span className="ms-1 inline-flex shrink-0 items-center gap-1">
          {action}
          {onDismiss ? (
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={dismissLabel ?? tx("dismiss")}
              icon={<Icon name="close" />}
              onClick={onDismiss}
            />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

export interface ToastItem {
  id: number;
  message: React.ReactNode;
  tone?: ToastTone;
  icon?: React.ReactNode;
}

export interface ToastRegionProps {
  toasts: readonly ToastItem[];
  onDismiss?: (id: number) => void;
  onPause?: (id: number) => void;
  onResume?: (id: number) => void;
  /** "fixed" (default) sits at the bottom of the viewport; "sticky" sticks to the bottom of a scrolling container */
  position?: "fixed" | "sticky";
  className?: string;
}

/**
 * Where toasts appear: bottom centre, clear of the safe area, announced politely. Render it once per screen; it stays
 * in the page while empty so the first toast is read out too.
 */
export function ToastRegion({
  toasts,
  onDismiss,
  onPause,
  onResume,
  position = "fixed",
  className,
}: ToastRegionProps) {
  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className={cx(
        position === "sticky"
          ? "pointer-events-none sticky bottom-16 z-10 flex h-0 flex-col items-center justify-end gap-2 phone:bottom-4"
          : "pointer-events-none fixed right-[max(1rem,env(safe-area-inset-right))] left-[max(1rem,env(safe-area-inset-left))] bottom-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] z-(--z-lc-toast) mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-col items-center gap-2",
        className,
      )}
    >
      {toasts.map((t) => (
        <Toast
          key={t.id}
          tone={t.tone}
          icon={t.icon}
          onDismiss={onDismiss ? () => onDismiss(t.id) : undefined}
          onPause={onPause ? () => onPause(t.id) : undefined}
          onResume={onResume ? () => onResume(t.id) : undefined}
        >
          {t.message}
        </Toast>
      ))}
    </div>
  );
}

interface ToastTimer {
  timeout: number | null;
  remaining: number;
  startedAt: number | null;
  paused: boolean;
}

/**
 * Toast state for a screen: `show` adds a persistent notice by default (`duration = null`), or an optional timed notice
 * when `duration` is a positive number of milliseconds (auto-dismiss is disabled under `prefers-reduced-motion: reduce`).
 * Pass `toasts`, `dismiss`, `pause`, and `resume` to `ToastRegion`.
 */
export function useToasts(duration: number | null = null) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, ToastTimer>());

  const clearTimer = useCallback((id: number) => {
    const entry = timers.current.get(id);
    if (entry?.timeout !== null && entry?.timeout !== undefined) window.clearTimeout(entry.timeout);
    timers.current.delete(id);
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      setToasts((all) => all.filter((t) => t.id !== id));
      clearTimer(id);
    },
    [clearTimer],
  );

  const pause = useCallback((id: number) => {
    const entry = timers.current.get(id);
    if (!entry || entry.paused) return;
    if (entry.timeout !== null) window.clearTimeout(entry.timeout);
    const elapsed = entry.startedAt !== null ? Date.now() - entry.startedAt : 0;
    entry.remaining = Math.max(0, entry.remaining - elapsed);
    entry.timeout = null;
    entry.startedAt = null;
    entry.paused = true;
  }, []);

  const resume = useCallback(
    (id: number) => {
      const entry = timers.current.get(id);
      if (!entry || !entry.paused) return;
      entry.paused = false;
      if (prefersReducedMotion()) return;
      if (entry.remaining <= 0) {
        dismiss(id);
        return;
      }
      entry.startedAt = Date.now();
      entry.timeout = window.setTimeout(() => dismiss(id), entry.remaining);
    },
    [dismiss],
  );

  const show = useCallback(
    (message: React.ReactNode, options: { tone?: ToastTone; icon?: React.ReactNode; duration?: number | null } = {}) => {
      const id = next.current++;
      const { duration: itemDuration, ...itemOptions } = options;
      const ms = itemDuration !== undefined ? itemDuration : duration;
      // At most three at once: the oldest leaves first
      setToasts((all) => {
        if (all.length >= 3) {
          for (const dropped of all.slice(0, all.length - 2)) clearTimer(dropped.id);
        }
        return [...all.slice(-2), { id, message, ...itemOptions }];
      });
      if (ms !== null && ms > 0 && !prefersReducedMotion()) {
        const startedAt = Date.now();
        const timeout = window.setTimeout(() => dismiss(id), ms);
        timers.current.set(id, { timeout, remaining: ms, startedAt, paused: false });
      }
      return id;
    },
    [clearTimer, dismiss, duration],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const entry of map.values()) {
        if (entry.timeout !== null) window.clearTimeout(entry.timeout);
      }
      map.clear();
    };
  }, []);

  return { toasts, show, dismiss, pause, resume };
}
