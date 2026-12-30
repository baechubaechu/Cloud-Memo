// 노트를 점, 링크를 선으로 그리는 캔버스. 자리 잡기는 d3-force, 끌기·확대·고르기는 여기서 한다.
// 전체 그래프(./GraphView)와 노트 주변 그래프(./LocalGraph)가 함께 쓴다.

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationNodeDatum } from "d3-force";
import { useEffect, useRef, type ReactElement } from "react";
import type { NoteLink } from "./noteGraph";

export type CanvasNode = {
  id: string;
  title: string;
  /** 이어진 노트 수. 점 크기를 정한다. */
  degree: number;
  /** CSS 색. 없으면 회색. */
  color?: string;
};

/** 다시 열었을 때 이어 볼 수 있게 남기는 것: 점의 자리와 보던 곳. */
export type GraphMemory = {
  places: Map<string, { x: number; y: number }>;
  /** 직접 옮기거나 확대한 적이 있을 때만. 없으면 전체가 들어오게 맞춘다. */
  view: View | null;
};

export function newGraphMemory(): GraphMemory {
  return { places: new Map(), view: null };
}

type View = { k: number; x: number; y: number };
type Dot = SimulationNodeDatum & { id: string; x: number; y: number };
type Line = { source: Dot; target: Dot };

type Props = {
  label: string;
  nodes: CanvasNode[];
  links: NoteLink[];
  memory: GraphMemory;
  /** 이 노트를 기준으로 그린 그래프면 그 노트. 늘 강조한다. */
  centerId?: string;
  selectedId?: string | null;
  /** 있으면 이 노트들만 또렷하게 그린다 (찾기, 폴더 짚기). */
  found?: ReadonlySet<string> | null;
  /** 값이 바뀌면 selectedId 가 가운데 오게 옮긴다. */
  focusTick?: number;
  /** 확대하지 않아도 이름을 모두 적는다. */
  allLabels?: boolean;
  /** 오른쪽을 덮고 있는 패널의 폭. 전체를 맞출 때 비켜 간다. */
  coveredRight?: number;
  /** 손가락으로 누르면 바로 연다. 아니면 먼저 고르고, 고른 점을 다시 눌러야 연다. */
  tapOpens?: boolean;
  onSelect?: (id: string | null) => void;
  onOpen: (id: string, newTab: boolean) => void;
};

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 6;
const MOVE_THRESHOLD = 4;
const FONT = "12px";

const radiusOf = (degree: number) => Math.min(14, 3.2 + Math.sqrt(degree) * 1.7);
const clampZoom = (k: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));

export function GraphCanvas(props: Props): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const engine = createEngine(canvasRef.current!, propsRef);
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  const { nodes, links, memory, centerId, selectedId, found, focusTick, coveredRight } = props;
  useEffect(() => engineRef.current?.setGraph(), [nodes, links, memory]);
  useEffect(() => engineRef.current?.draw(), [centerId, selectedId, found]);
  useEffect(() => engineRef.current?.fitIfUntouched(), [coveredRight]);
  useEffect(() => {
    if (focusTick) engineRef.current?.focusSelected();
  }, [focusTick]);

  // 노트를 여는 일은 이름 찾기와 고른 노트의 단추로도 할 수 있어, 캔버스는 그림으로만 알린다.
  return <canvas ref={canvasRef} role="img" aria-label={props.label} className="absolute inset-0 h-full w-full touch-none select-none" />;
}

type Engine = {
  setGraph: () => void;
  draw: () => void;
  fitIfUntouched: () => void;
  focusSelected: () => void;
  destroy: () => void;
};

function createEngine(canvas: HTMLCanvasElement, propsRef: { current: Props }): Engine {
  const ctx = canvas.getContext("2d")!;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0;
  let height = 0;
  let view: View = { k: 1, x: 0, y: 0 };
  let dots: Dot[] = [];
  let lines: Line[] = [];
  let info = new Map<string, CanvasNode>();
  let neighbors = new Map<string, Set<string>>();
  let shape = "";
  let hovered: string | null = null;
  let frame = 0;
  let colors = readColors();
  let colorCache = new Map<string, string>();
  const textWidths = new Map<string, number>();

  const linkForce = forceLink<Dot, Line>([]).distance(38);
  const sim: Simulation<Dot, Line> = forceSimulation<Dot, Line>([])
    .force("link", linkForce)
    .force("charge", forceManyBody<Dot>().strength(-60).distanceMax(420))
    .force("x", forceX<Dot>(0).strength(0.06))
    .force("y", forceY<Dot>(0).strength(0.06))
    .force("collide", forceCollide<Dot>((dot) => radiusOf(info.get(dot.id)?.degree ?? 0) + 2.5))
    .stop();

  function readColors() {
    const style = getComputedStyle(document.documentElement);
    const ink = style.getPropertyValue("--ink-900").trim() || "16 23 39";
    return { ink, surface: style.getPropertyValue("--surface").trim() || "255 255 255", font: getComputedStyle(document.body).fontFamily };
  }
  const inkAt = (alpha: number) => `rgb(${colors.ink} / ${alpha})`;

  /** 캔버스는 var(--x, #hex) 를 모른다. */
  function plainColor(color: string): string {
    const known = colorCache.get(color);
    if (known) return known;
    const parts = /^var\((--[\w-]+),\s*(.+)\)$/.exec(color);
    const value = parts ? getComputedStyle(document.documentElement).getPropertyValue(parts[1]).trim() || parts[2] : color;
    colorCache.set(color, value);
    return value;
  }

  // ---------- 그리기 ----------

  function draw(): void {
    if (!frame) frame = window.requestAnimationFrame(render);
  }

  function render(): void {
    frame = 0;
    if (sim.alpha() > sim.alphaMin()) {
      sim.tick();
      remember();
      if (!propsRef.current.memory.view && !drag) fit();
      draw();
    }
    paint();
  }

  const sx = (x: number) => x * view.k + view.x;
  const sy = (y: number) => y * view.k + view.y;
  // 멀리서 봐도 점이 사라지지 않게 확대보다 천천히 작아진다.
  const screenRadius = (id: string) => Math.max(2, radiusOf(info.get(id)?.degree ?? 0) * Math.sqrt(view.k));

  function paint(): void {
    const { centerId, selectedId, found, allLabels } = propsRef.current;
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const pointed = hovered ?? selectedId ?? null;
    const near = pointed && info.has(pointed) ? (neighbors.get(pointed) ?? new Set<string>()) : null;
    const strong = (id: string) => (near ? id === pointed || near.has(id) : found ? found.has(id) : true);

    ctx.lineWidth = 1;
    ctx.strokeStyle = inkAt(near || found ? 0.06 : 0.17);
    ctx.beginPath();
    for (const { source, target } of lines) {
      if (near && (source.id === pointed || target.id === pointed)) continue;
      ctx.moveTo(sx(source.x), sy(source.y));
      ctx.lineTo(sx(target.x), sy(target.y));
    }
    ctx.stroke();
    if (near) {
      ctx.strokeStyle = inkAt(0.5);
      ctx.beginPath();
      for (const { source, target } of lines) {
        if (source.id !== pointed && target.id !== pointed) continue;
        ctx.moveTo(sx(source.x), sy(source.y));
        ctx.lineTo(sx(target.x), sy(target.y));
      }
      ctx.stroke();
    }

    const onScreen: Dot[] = [];
    for (const dot of dots) {
      const [x, y, r] = [sx(dot.x), sy(dot.y), screenRadius(dot.id)];
      if (x < -r || y < -r || x > width + r || y > height + r) continue;
      onScreen.push(dot);
      const main = dot.id === centerId;
      const color = info.get(dot.id)?.color;
      ctx.globalAlpha = strong(dot.id) ? 1 : 0.18;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      // 바탕색 테두리가 겹친 점을 갈라 준다.
      ctx.lineWidth = 2;
      ctx.strokeStyle = `rgb(${colors.surface})`;
      ctx.stroke();
      ctx.fillStyle = color ? plainColor(color) : main ? inkAt(1) : solidGray();
      ctx.fill();
      if (dot.id === pointed || main) {
        ctx.beginPath();
        ctx.arc(x, y, r + 3, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = inkAt(0.75);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    paintLabels(onScreen, { pointed, near, centerId, found: found ?? null, allLabels: !!allLabels, strong });
  }

  /** 뒤의 선이 비치지 않게 글자색을 바탕에 미리 섞은 회색. */
  function solidGray(): string {
    const [ink, surface] = [colors.ink, colors.surface].map((value) => value.split(/\s+/).map(Number));
    return `rgb(${ink.map((v, i) => Math.round(v * 0.45 + surface[i] * 0.55)).join(" ")})`;
  }

  function paintLabels(
    onScreen: Dot[],
    state: {
      pointed: string | null; near: Set<string> | null; centerId?: string; found: ReadonlySet<string> | null;
      allLabels: boolean; strong: (id: string) => boolean;
    },
  ): void {
    const { pointed, near, centerId, found, allLabels, strong } = state;
    ctx.font = `${FONT} ${colors.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    // 자리를 잡느라 움직이는 동안에는 짚은 것만 적는다. 글자가 깜박이지 않게.
    const moving = sim.alpha() > 0.25 && !drag && !allLabels;
    const rank = (id: string) =>
      (id === pointed ? 1e6 : 0) + (id === centerId ? 1e5 : 0) + (near?.has(id) || found?.has(id) ? 1e4 : 0) + (info.get(id)?.degree ?? 0);
    const wanted = onScreen.filter(({ id }) => {
      if (id === pointed || near?.has(id)) return true;
      if (near && !allLabels) return false;
      if (found) return found.has(id);
      if (moving) return false;
      return allLabels || view.k * (1 + Math.min(info.get(id)?.degree ?? 0, 12) * 0.16) > 1.5;
    });
    wanted.sort((a, b) => rank(b.id) - rank(a.id));
    const boxes: Array<[number, number, number, number]> = [];
    for (const { id, x, y } of wanted) {
      if (boxes.length >= 160) break;
      const title = shorten(info.get(id)?.title || "무제 노트", id === pointed ? 60 : 22);
      let textWidth = textWidths.get(title);
      if (textWidth === undefined) textWidths.set(title, (textWidth = ctx.measureText(title).width));
      const left = sx(x) - textWidth / 2;
      const taken = (y0: number) => boxes.some((b) => left - 3 < b[2] && left + textWidth + 3 > b[0] && y0 - 1 < b[3] && y0 + 14 > b[1]);
      // 점 아래에 적고, 다른 이름과 겹치면 위에 적어 본다.
      const below = sy(y) + screenRadius(id) + 4;
      const above = sy(y) - screenRadius(id) - 17;
      const top = id === pointed || !taken(below) ? below : above;
      if (id !== pointed && taken(top)) continue;
      boxes.push([left - 3, top - 1, left + textWidth + 3, top + 14]);
      ctx.globalAlpha = strong(id) ? 1 : 0.25;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeStyle = `rgb(${colors.surface})`;
      ctx.strokeText(title, sx(x), top);
      ctx.fillStyle = inkAt(id === pointed || id === centerId ? 1 : 0.78);
      ctx.fillText(title, sx(x), top);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- 자리와 보기 ----------

  function remember(): void {
    const { places } = propsRef.current.memory;
    for (const { id, x, y } of dots) places.set(id, { x, y });
  }

  function setView(next: View): void {
    view = next;
    propsRef.current.memory.view = next;
    draw();
  }

  function fit(): void {
    if (dots.length === 0 || width === 0) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { x, y } of dots) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    const usable = Math.max(80, width - (propsRef.current.coveredRight ?? 0));
    const margin = propsRef.current.allLabels ? 56 : 32;
    const k = clampZoom(Math.min((usable - margin * 2) / Math.max(1, x1 - x0), (height - margin * 2) / Math.max(1, y1 - y0), 1.5));
    view = { k, x: usable / 2 - (k * (x0 + x1)) / 2, y: height / 2 - (k * (y0 + y1)) / 2 };
  }

  function zoomAt(px: number, py: number, factor: number): void {
    const k = clampZoom(view.k * factor);
    const ratio = k / view.k;
    setView({ k, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio });
  }

  function setGraph(): void {
    const { nodes, links, memory } = propsRef.current;
    info = new Map(nodes.map((node) => [node.id, node]));
    if (hovered && !info.has(hovered)) hovered = null;
    // 제목이나 색만 바뀌었으면 자리는 그대로 둔다.
    const nextShape = `${nodes.map((node) => node.id).join()}|${links.join()}`;
    if (nextShape === shape) {
      draw();
      return;
    }
    shape = nextShape;
    const old = new Map(dots.map((dot) => [dot.id, dot]));
    neighbors = new Map(nodes.map((node) => [node.id, new Set<string>()]));
    for (const [a, b] of links) {
      neighbors.get(a)?.add(b);
      neighbors.get(b)?.add(a);
    }
    let placed = 0;
    dots = nodes.map(({ id }, i) => {
      const kept = old.get(id);
      if (kept) {
        placed += 1;
        return kept;
      }
      const place = memory.places.get(id);
      if (place) {
        placed += 1;
        return { id, x: place.x, y: place.y };
      }
      // 이미 자리 잡은 이웃이 있으면 그 옆에서 시작한다.
      const beside = [...(neighbors.get(id) ?? [])].map((other) => old.get(other) ?? memory.places.get(other)).find(Boolean);
      const angle = i * 2.4;
      const far = beside ? 20 : 10 * Math.sqrt(i + 1);
      return { id, x: (beside?.x ?? 0) + Math.cos(angle) * far, y: (beside?.y ?? 0) + Math.sin(angle) * far };
    });
    const byId = new Map(dots.map((dot) => [dot.id, dot]));
    lines = links.map(([a, b]) => ({ source: byId.get(a)!, target: byId.get(b)! }));
    sim.nodes(dots);
    linkForce.links(lines);
    // 자리가 다 있으면 (다시 연 것) 움직이지 않는다.
    const fresh = dots.length > 0 && placed < dots.length * 0.5;
    sim.alpha(placed === dots.length && old.size === 0 ? 0 : fresh ? 1 : 0.3);
    settle(fresh ? 60 : 0);
    if (memory.view) view = memory.view;
    else fit();
    draw();
  }

  /** 앞부분은 보이지 않게 계산해, 뭉친 데서 터져 나오는 것처럼 보이지 않게 한다. */
  function settle(ticks: number): void {
    const enough = calm.matches ? 300 : ticks;
    for (let i = 0; i < enough && sim.alpha() > sim.alphaMin(); i += 1) sim.tick();
    if (calm.matches) sim.alpha(0);
    remember();
  }

  // ---------- 손과 마우스 ----------

  type Drag = { dot: Dot | null; startX: number; startY: number; moved: boolean };
  let drag: Drag | null = null;
  const pointers = new Map<number, { x: number; y: number }>();

  const at = (ev: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: ev.clientX - box.left, y: ev.clientY - box.top };
  };

  function dotAt(x: number, y: number, slack: number): Dot | null {
    let best: Dot | null = null;
    let bestGap = slack;
    for (const dot of dots) {
      const gap = Math.hypot(sx(dot.x) - x, sy(dot.y) - y) - screenRadius(dot.id);
      if (gap < bestGap) {
        best = dot;
        bestGap = gap;
      }
    }
    return best;
  }
  const slackOf = (ev: PointerEvent) => (ev.pointerType === "mouse" ? 5 : 16);

  function setHovered(id: string | null): void {
    if (hovered === id) return;
    hovered = id;
    canvas.style.cursor = id ? "pointer" : "";
    draw();
  }

  function releaseDot(): void {
    if (drag?.dot) {
      drag.dot.fx = null;
      drag.dot.fy = null;
    }
    sim.alphaTarget(0);
    drag = null;
  }

  function onPointerDown(ev: PointerEvent): void {
    if (ev.button > 1) return;
    canvas.setPointerCapture(ev.pointerId);
    const point = at(ev);
    pointers.set(ev.pointerId, point);
    if (pointers.size > 1) {
      releaseDot();
      return;
    }
    drag = { dot: dotAt(point.x, point.y, slackOf(ev)), startX: point.x, startY: point.y, moved: false };
  }

  function onPointerMove(ev: PointerEvent): void {
    const point = at(ev);
    const last = pointers.get(ev.pointerId);
    if (!last) {
      if (ev.pointerType === "mouse") setHovered(dotAt(point.x, point.y, 5)?.id ?? null);
      return;
    }
    if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== ev.pointerId)![1];
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      const after = Math.hypot(point.x - other.x, point.y - other.y);
      pointers.set(ev.pointerId, point);
      view = { ...view, x: view.x + (point.x - last.x) / 2, y: view.y + (point.y - last.y) / 2 };
      zoomAt((point.x + other.x) / 2, (point.y + other.y) / 2, before > 0 ? after / before : 1);
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(point.x - drag.startX, point.y - drag.startY) < MOVE_THRESHOLD) return;
    drag.moved = true;
    pointers.set(ev.pointerId, point);
    if (drag.dot) {
      drag.dot.fx = (point.x - view.x) / view.k;
      drag.dot.fy = (point.y - view.y) / view.k;
      if (calm.matches) {
        drag.dot.x = drag.dot.fx;
        drag.dot.y = drag.dot.fy;
        remember();
      } else sim.alphaTarget(0.25).alpha(Math.max(sim.alpha(), 0.25));
      draw();
    } else {
      setView({ ...view, x: view.x + point.x - last.x, y: view.y + point.y - last.y });
    }
  }

  function onPointerUp(ev: PointerEvent): void {
    if (!pointers.delete(ev.pointerId)) return;
    const done = drag;
    releaseDot();
    // 두 손가락 중 하나만 뗐을 때 남은 손가락이 화면을 이어서 옮기게 한다.
    const rest = [...pointers.values()][0];
    if (rest) drag = { dot: null, startX: rest.x, startY: rest.y, moved: true };
    if (ev.type === "pointercancel" || !done || done.moved) return;
    const { onOpen, onSelect, selectedId, tapOpens } = propsRef.current;
    const id = done.dot?.id ?? null;
    if (!id) {
      if (ev.button === 0) onSelect?.(null);
    } else if (ev.pointerType === "mouse" || tapOpens || id === selectedId) {
      onOpen(id, ev.button === 1 || ev.ctrlKey || ev.metaKey);
    } else onSelect?.(id);
  }

  function onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const point = at(ev);
    const step = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    // 터치패드에서 두 손가락을 벌리면 ctrlKey 가 켜진 작은 값으로 온다.
    zoomAt(point.x, point.y, Math.exp(-step * (ev.ctrlKey ? 0.01 : 0.0015)));
  }

  const onLeave = () => setHovered(null);
  // 가운데 버튼의 자동 스크롤을 막는다.
  const onMouseDown = (ev: MouseEvent) => {
    if (ev.button === 1) ev.preventDefault();
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  const resize = new ResizeObserver(() => {
    const before = { width, height };
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    if (!propsRef.current.memory.view) fit();
    else if (before.width) setView({ ...view, x: view.x + (width - before.width) / 2, y: view.y + (height - before.height) / 2 });
    // 크기를 바꾸면 캔버스가 비므로 다음 프레임을 기다리지 않고 그린다.
    paint();
  });
  resize.observe(canvas);

  const theme = new MutationObserver(() => {
    colors = readColors();
    colorCache = new Map();
    draw();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  return {
    setGraph,
    draw,
    fitIfUntouched: () => {
      if (propsRef.current.memory.view) return;
      fit();
      draw();
    },
    focusSelected: () => {
      const dot = dots.find(({ id }) => id === propsRef.current.selectedId);
      if (!dot) return;
      const k = Math.max(view.k, 1.2);
      setView({ k, x: (width - (propsRef.current.coveredRight ?? 0)) / 2 - dot.x * k, y: height / 2 - dot.y * k });
    },
    destroy: () => {
      sim.stop();
      if (frame) window.cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
}

function shorten(text: string, length: number): string {
  const chars = [...text];
  return chars.length > length ? `${chars.slice(0, length - 1).join("")}…` : text;
}
