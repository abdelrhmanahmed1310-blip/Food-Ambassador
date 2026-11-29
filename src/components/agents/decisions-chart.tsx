/**
 * An agent's decisions per month as stacked bars (ADR-175): approved by
 * people, rejected, and carried out by the agent itself. Server-rendered SVG,
 * no script; months run left to right in both languages, like the dates. The
 * monthly table beside it on the page gives the same numbers in text, and
 * each bar names its figures on hover.
 */

type Series = "approved" | "rejected" | "acted";

const FILL: Record<Series, string> = {
  approved: "fill-series-1",
  rejected: "fill-series-2",
  acted: "fill-series-3",
};
const SWATCH: Record<Series, string> = {
  approved: "bg-series-1",
  rejected: "bg-series-2",
  acted: "bg-series-3",
};
const ORDER: Series[] = ["approved", "rejected", "acted"];

export function DecisionsChart({
  months,
  label,
  names,
  formatNumber,
}: {
  months: Array<{ month: string; approved: number; rejected: number; acted: number }>;
  label: string;
  names: Record<Series, string>;
  formatNumber: (v: number) => string;
}) {
  const W = 600;
  const H = 160;
  const pad = { top: 16, bottom: 24, side: 8 };
  const usable = H - pad.top - pad.bottom;
  const totals = months.map((m) => m.approved + m.rejected + m.acted);
  const max = Math.max(...totals, 0);
  if (max === 0) return null;
  const slot = (W - pad.side * 2) / months.length;
  const barW = Math.min(48, slot * 0.5);
  const GAP = 2;
  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-center gap-4 text-xs">
        <span className="font-medium">{label}</span>
        {ORDER.map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <span aria-hidden className={`inline-block h-2.5 w-2.5 rounded-sm ${SWATCH[s]}`} />
            {names[s]}
          </span>
        ))}
      </figcaption>
      <div dir="ltr">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={label}
          className="h-40 w-full"
          preserveAspectRatio="none"
        >
          <line
            x1={pad.side}
            x2={W - pad.side}
            y1={pad.top}
            y2={pad.top}
            className="stroke-border"
            strokeDasharray="3 4"
          />
          <text x={pad.side} y={pad.top - 4} className="fill-muted text-[10px]">
            {formatNumber(max)}
          </text>
          {months.map((m, i) => {
            const x = pad.side + i * slot + (slot - barW) / 2;
            let y = pad.top + usable;
            const total = totals[i];
            const parts = ORDER.filter((s) => m[s] > 0);
            return (
              <g key={m.month}>
                {parts.map((s, j) => {
                  const h = (m[s] / max) * usable;
                  const top = j === parts.length - 1;
                  // A 2px surface gap between stacked segments.
                  const height = Math.max(h - (top ? 0 : GAP), 1);
                  y -= h;
                  const sy = y + (top ? 0 : GAP);
                  // Only the top of the bar is rounded: square off the corners below it.
                  return (
                    <g key={s} className={FILL[s]}>
                      <rect x={x} y={sy} width={barW} height={height} rx={top ? 4 : 0} />
                      {top && height > 4 ? (
                        <rect x={x} y={sy + 4} width={barW} height={height - 4} />
                      ) : null}
                    </g>
                  );
                })}
                {/* The hover target is the whole column, larger than the marks. */}
                <rect
                  x={pad.side + i * slot}
                  y={pad.top}
                  width={slot}
                  height={usable}
                  fill="transparent"
                >
                  <title>
                    {`${m.month}: ${ORDER.map((s) => `${names[s]} ${formatNumber(m[s])}`).join(" · ")}`}
                  </title>
                </rect>
                {total > 0 ? (
                  <text
                    x={x + barW / 2}
                    y={pad.top + usable - (total / max) * usable - 3}
                    textAnchor="middle"
                    className="fill-foreground text-[10px]"
                  >
                    {formatNumber(total)}
                  </text>
                ) : null}
                <text
                  x={x + barW / 2}
                  y={H - 6}
                  textAnchor="middle"
                  className="fill-muted text-[10px]"
                >
                  {m.month}
                </text>
              </g>
            );
          })}
          <line
            x1={pad.side}
            x2={W - pad.side}
            y1={pad.top + usable}
            y2={pad.top + usable}
            className="stroke-border"
          />
        </svg>
      </div>
    </figure>
  );
}
