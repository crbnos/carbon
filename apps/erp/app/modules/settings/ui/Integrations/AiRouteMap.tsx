// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Plural } from "@lingui/react/macro";
import { useLingui } from "@lingui/react/macro";
import { useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { LuTriangleAlert } from "react-icons/lu";

/** One feature as the map draws it. */
export type MapFeature = {
  id: string;
  title: string;
  /** `broken`: on, but no model resolves; `reason` says why. */
  state: "on" | "off" | "broken";
  model?: string;
  /** The provider node it ends at, such as `openai` or `instance`. */
  providerKey?: string;
  providerLabel?: string;
  providerMark?: ReactNode;
  reason?: string;
};

type Point = { x: number; y: number };
type Edge = {
  id: string;
  feature: string;
  from: Point;
  to: Point;
  broken: boolean;
};

const NO_MODEL = "m:none";
const modelNode = (feature: MapFeature) =>
  feature.state === "broken"
    ? NO_MODEL
    : `m:${feature.providerKey}:${feature.model}`;
const providerNode = (key: string) => `p:${key}`;

function curve({ from, to }: Pick<Edge, "from" | "to">) {
  const dx = Math.max(24, (to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

/**
 * Where each feature's requests go: feature, then the model it resolves to,
 * then the provider that serves it, joined by drawn lines. Hovering or
 * focusing a feature lights its path. Below an @xl container it becomes a
 * list, as three columns no longer fit.
 */
export function AiRouteMap({
  features,
  onSelect
}: {
  features: MapFeature[];
  /** Called with a feature's id when its node is pressed. */
  onSelect: (id: string) => void;
}) {
  const { t } = useLingui();
  const reduceMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const [edges, setEdges] = useState<Edge[]>([]);
  const [lit, setLit] = useState<string | null>(null);

  const live = features.filter((feature) => feature.state === "on");
  const models = [
    ...new Map(
      live.map((feature) => [
        modelNode(feature),
        {
          key: modelNode(feature),
          model: feature.model ?? "",
          count: live.filter((other) => modelNode(other) === modelNode(feature))
            .length
        }
      ])
    ).values()
  ];
  const providers = [
    ...new Map(
      live.map((feature) => [
        feature.providerKey ?? "",
        {
          key: feature.providerKey ?? "",
          label: feature.providerLabel ?? "",
          mark: feature.providerMark
        }
      ])
    ).values()
  ];
  const anyBroken = features.some((feature) => feature.state === "broken");
  const litFeature = features.find((feature) => feature.id === lit);
  const litNodes = new Set(
    litFeature && litFeature.state !== "off"
      ? [modelNode(litFeature), providerNode(litFeature.providerKey ?? "")]
      : []
  );

  const register = useCallback(
    (id: string) => (element: HTMLElement | null) => {
      if (element) nodes.current.set(id, element);
      else nodes.current.delete(id);
    },
    []
  );

  // The lines follow the nodes: measured after layout and on every resize.
  const shape = features
    .map((feature) => `${feature.id}:${feature.state}:${modelNode(feature)}`)
    .join("|");
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const box = container.getBoundingClientRect();
      const point = (id: string, side: "left" | "right"): Point | null => {
        const rect = nodes.current.get(id)?.getBoundingClientRect();
        if (!rect || rect.width === 0) return null;
        return {
          x: (side === "right" ? rect.right : rect.left) - box.left,
          y: rect.top + rect.height / 2 - box.top
        };
      };
      const next: Edge[] = [];
      for (const feature of features) {
        if (feature.state === "off") continue;
        const from = point(`f:${feature.id}`, "right");
        const to = point(modelNode(feature), "left");
        if (from && to) {
          next.push({
            id: `${feature.id}:model`,
            feature: feature.id,
            from,
            to,
            broken: feature.state === "broken"
          });
        }
        if (feature.state !== "on") continue;
        const out = point(modelNode(feature), "right");
        const end = point(providerNode(feature.providerKey ?? ""), "left");
        if (out && end) {
          next.push({
            id: `${feature.id}:provider`,
            feature: feature.id,
            from: out,
            to: end,
            broken: false
          });
        }
      }
      setEdges(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
    // `shape` is what moves a node; `features` itself is a new array each render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  return (
    <>
      <div
        ref={containerRef}
        className="relative hidden @xl:block"
        onPointerLeave={() => setLit(null)}
      >
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          {edges.map((edge) => {
            const isLit = lit === edge.feature;
            return (
              <path
                key={edge.id}
                d={curve(edge)}
                className={cn(
                  "fill-none transition-[stroke,opacity,stroke-width] duration-200 ease-out",
                  edge.broken
                    ? "stroke-destructive/60 [stroke-dasharray:4_4]"
                    : "stroke-muted-foreground/45",
                  isLit && !edge.broken && "stroke-foreground/70",
                  lit !== null && !isLit && "opacity-25"
                )}
                strokeWidth={isLit ? 1.75 : 1.25}
              />
            );
          })}
          {!reduceMotion &&
            edges
              .filter((edge) => edge.feature === lit && !edge.broken)
              .map((edge) => (
                <circle key={edge.id} r={2.5} className="fill-foreground">
                  <animateMotion
                    dur="1.1s"
                    repeatCount="indefinite"
                    path={curve(edge)}
                  />
                </circle>
              ))}
        </svg>

        <div className="relative grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.9fr)] gap-x-12">
          <ColumnLabel>{t`Feature`}</ColumnLabel>
          <ColumnLabel>{t`Model`}</ColumnLabel>
          <ColumnLabel>{t`Provider`}</ColumnLabel>

          <div className="flex flex-col gap-1.5">
            {features.map((feature) => (
              <button
                key={feature.id}
                ref={register(`f:${feature.id}`)}
                type="button"
                onClick={() => onSelect(feature.id)}
                onPointerEnter={() => setLit(feature.id)}
                // The drawer focuses its first control on open; only a
                // keyboard focus lights a path.
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible"))
                    setLit(feature.id);
                }}
                onBlur={() => setLit(null)}
                className={cn(
                  "flex h-8 min-w-0 items-center gap-2 rounded-md border bg-card px-2.5 text-left text-xs font-medium",
                  "outline-none transition-[border-color,opacity,background-color] duration-150 ease-out",
                  "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
                  feature.state === "off"
                    ? "border-dashed border-border text-muted-foreground"
                    : "border-border",
                  feature.state === "broken" && "border-destructive/40",
                  lit === feature.id && "border-foreground/40",
                  lit !== null && lit !== feature.id && "opacity-50"
                )}
              >
                <Led state={feature.state} />
                <span className="truncate">{feature.title}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-col justify-center gap-2">
            {models.map((model) => (
              <div
                key={model.key}
                ref={register(model.key)}
                className={cn(
                  "flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-card px-2.5 py-1.5",
                  "transition-[border-color,opacity] duration-150 ease-out",
                  litNodes.has(model.key) && "border-foreground/40",
                  lit !== null && !litNodes.has(model.key) && "opacity-50"
                )}
              >
                <span className="truncate font-mono text-xs text-foreground">
                  {model.model}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  <Plural
                    value={model.count}
                    one="# feature"
                    other="# features"
                  />
                </span>
              </div>
            ))}
            {anyBroken && (
              <div
                ref={register(NO_MODEL)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md border border-dashed border-destructive/50 bg-card px-2.5 py-1.5 text-xs text-destructive",
                  lit !== null && !litNodes.has(NO_MODEL) && "opacity-50"
                )}
              >
                <LuTriangleAlert className="size-3.5 shrink-0" />
                {t`No model`}
              </div>
            )}
            {models.length === 0 && !anyBroken && (
              <span className="text-xs text-muted-foreground">{t`Every feature is off.`}</span>
            )}
          </div>

          <div className="flex flex-col justify-center gap-2">
            {providers.map((provider) => (
              <div
                key={provider.key}
                ref={register(providerNode(provider.key))}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-xs font-medium",
                  "transition-[border-color,opacity] duration-150 ease-out",
                  litNodes.has(providerNode(provider.key)) &&
                    "border-foreground/40",
                  lit !== null &&
                    !litNodes.has(providerNode(provider.key)) &&
                    "opacity-50"
                )}
              >
                <span className="shrink-0 text-foreground">
                  {provider.mark}
                </span>
                <span className="truncate">{provider.label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Narrow: the same routes as a list. */}
      <ul className="flex flex-col divide-y divide-border @xl:hidden">
        {features.map((feature) => (
          <li key={feature.id}>
            <button
              type="button"
              onClick={() => onSelect(feature.id)}
              className="flex w-full min-w-0 items-center gap-2 py-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Led state={feature.state} />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate font-medium",
                  feature.state === "off" && "text-muted-foreground"
                )}
              >
                {feature.title}
              </span>
              <RouteTarget feature={feature} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function RouteTarget({ feature }: { feature: MapFeature }) {
  const { t } = useLingui();
  if (feature.state === "off")
    return <span className="shrink-0 text-muted-foreground">{t`Off`}</span>;
  if (feature.state === "broken")
    return <span className="shrink-0 text-destructive">{t`No model`}</span>;
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5 text-muted-foreground">
      <span className="truncate font-mono text-foreground">
        {feature.model}
      </span>
      <span className="shrink-0">{feature.providerMark}</span>
    </span>
  );
}

function ColumnLabel({ children }: { children: ReactNode }) {
  return (
    <span className="pb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
      {children}
    </span>
  );
}

/** A feature's state as a lamp: lit when it runs, red when it cannot. */
export function Led({ state }: { state: MapFeature["state"] }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        state === "on" &&
          "bg-emerald-500 shadow-[0_0_0_3px] shadow-emerald-500/15",
        state === "off" && "bg-muted-foreground/30",
        state === "broken" &&
          "bg-destructive shadow-[0_0_0_3px] shadow-destructive/15"
      )}
    />
  );
}
