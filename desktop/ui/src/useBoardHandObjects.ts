import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { applyObjectChanges, iconAtPoint, isIconItem, type BoardItem, type ObjectChanges } from "./boardObjects";
import { toPixels, type Point } from "./boardGeometry";

type Pinch = { id: string; offset: Point; preview?: BoardItem };
type Pointing = { from: string; finished: boolean };

function followLink(gesture: Pointing, point: Point,
  items: BoardItem[], connect: (from: string, to: string) => void) {
  if (gesture.finished) return;
  const target = iconAtPoint(items, point, true);
  if (!target || target.id === gesture.from) return { from: gesture.from, at: point };
  connect(gesture.from, target.id);
  gesture.finished = true;
}

export function useBoardHandObjects({ enabled, items, update, connect, select }: {
  enabled: boolean; items: BoardItem[];
  update: (id: string, changes: ObjectChanges) => void;
  connect: (from: string, to: string) => void;
  select: (id: string) => void;
}) {
  const pinch = useRef<Pinch | null | undefined>(undefined);
  const pointing = useRef<Pointing | undefined>(undefined);
  const usedLink = useRef(false);
  const [movingIcon, setMovingIcon] = useState<BoardItem>();
  const [linkPreview, setLinkPreview] = useState<{ from: string; at: Point }>();

  const reset = useCallback(() => {
    pinch.current = undefined;
    pointing.current = undefined;
    usedLink.current = false;
    setMovingIcon(undefined);
    setLinkPreview(undefined);
  }, []);
  useLayoutEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  function finishPinch() {
    const gesture = pinch.current;
    pinch.current = undefined;
    if (gesture?.preview) update(gesture.id, { center: gesture.preview.center });
    setMovingIcon(undefined);
  }

  function beginPinch(point: Point): Pinch | null {
    const item = iconAtPoint(items, point, true);
    if (!item) return null;
    const at = toPixels(point);
    select(item.id);
    return { id: item.id, offset: { x: item.center.x - at.x, y: item.center.y - at.y } };
  }

  function pinchAt(point: Point | null, start?: Point) {
    if (!enabled) return;
    if (!point) return finishPinch();
    if (pinch.current === undefined) pinch.current = beginPinch(start ?? point);
    const gesture = pinch.current;
    if (!gesture) return;
    const item = items.find(item => item.id === gesture.id);
    if (!isIconItem(item)) return;
    const at = toPixels(point);
    gesture.preview = applyObjectChanges(item, { center: { x: at.x + gesture.offset.x, y: at.y + gesture.offset.y } });
    setMovingIcon(gesture.preview);
  }

  function beginPointing(point: Point, canStart: boolean): Pointing | undefined {
    const source = canStart && iconAtPoint(items, point, true);
    usedLink.current = Boolean(source);
    if (!source) return;
    select(source.id);
    return { from: source.id, finished: false };
  }

  function pointAt(point: Point | null, canStart = true) {
    if (!enabled) return false;
    if (!point) {
      pointing.current = undefined;
      setLinkPreview(undefined);
      return usedLink.current;
    }
    const gesture = pointing.current ??= beginPointing(point, canStart);
    if (!gesture) return false;
    setLinkPreview(followLink(gesture, point, items, connect));
    return true;
  }

  return { pinchAt, pointAt, reset, usedLink, movingIcon, linkPreview };
}
