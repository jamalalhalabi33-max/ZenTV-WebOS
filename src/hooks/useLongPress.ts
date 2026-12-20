import { useCallback, useRef } from 'react';
import type React from 'react';

interface LongPressHandlers<T extends HTMLElement> {
  onClick: (e: React.MouseEvent<T>) => void;
  onKeyDown: (e: React.KeyboardEvent<T>) => void;
  onKeyUp: (e: React.KeyboardEvent<T>) => void;
  onPointerDown: (e: React.PointerEvent<T>) => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
  onContextMenu: (e: React.MouseEvent<T>) => void;
}

const LONG_PRESS_MS = 520;

export function useLongPress<T extends HTMLElement = HTMLButtonElement>(
  onActivate: () => void,
  onLongPress?: () => void
): LongPressHandlers<T> {
  const timerRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const keyHeldRef = useRef(false);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    if (!onLongPress) return;
    clear();
    triggeredRef.current = false;
    timerRef.current = window.setTimeout(() => {
      triggeredRef.current = true;
      onLongPress();
    }, LONG_PRESS_MS);
  }, [clear, onLongPress]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<T>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      startTimer();
    },
    [startTimer]
  );

  const onPointerUp = useCallback(() => {
    clear();
  }, [clear]);

  const onPointerLeave = useCallback(() => {
    clear();
  }, [clear]);

  const onPointerCancel = useCallback(() => {
    clear();
  }, [clear]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<T>) => {
      if (e.key !== 'Enter' && e.keyCode !== 13) return;
      e.preventDefault();
      if (e.repeat || keyHeldRef.current) return;
      keyHeldRef.current = true;
      startTimer();
    },
    [startTimer]
  );

  const onKeyUp = useCallback(
    (e: React.KeyboardEvent<T>) => {
      if (e.key !== 'Enter' && e.keyCode !== 13) return;
      e.preventDefault();
      const firedLong = triggeredRef.current;
      keyHeldRef.current = false;
      triggeredRef.current = false;
      clear();
      if (!firedLong) {
        onActivate();
      }
    },
    [clear, onActivate]
  );

  const onClick = useCallback(
    (e: React.MouseEvent<T>) => {
      if (triggeredRef.current) {
        e.preventDefault();
        e.stopPropagation();
        triggeredRef.current = false;
        return;
      }
      clear();
      onActivate();
    },
    [clear, onActivate]
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent<T>) => {
      if (!onLongPress) return;
      e.preventDefault();
      clear();
      triggeredRef.current = false;
      onLongPress();
    },
    [clear, onLongPress]
  );

  return {
    onClick,
    onKeyDown,
    onKeyUp,
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onContextMenu,
  };
}
