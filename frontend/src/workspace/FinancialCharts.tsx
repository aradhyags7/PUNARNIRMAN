import { useState } from 'react';
import { number, rupees, totalHousing, type Plan } from './model';

interface CashChartProps {
  plan: Plan;
  period: number;
  original?: Plan;
  onSelectPeriod?: (period: number) => void;
  compact?: boolean;
}

export function CashChart({ plan, period, original, onSelectPeriod, compact = false }: CashChartProps) {
  const [hoveredPeriod, setHoveredPeriod] = useState<number | null>(null);
  const series = [plan, original].filter((item): item is Plan => !!item);
  const values = series.flatMap((item) => item.period_states.map((state) => state.cash_balance_inr));
  const maxVal = Math.max(1, ...values);
  const minVal = Math.min(0, ...values);
  const span = Math.max(1, maxVal - minVal);
  const last = Math.max(1, ...series.map((item) => item.period_states.length - 1));
  const monthSize = plan.period_months ?? 6;

  const left = 48;
  const right = 342;
  const topPad = 14;
  const bottomPad = 104;
  const width = 360;
  const height = 132;

  const x = (t: number) => left + ((right - left) * t) / last;
  const y = (val: number) => bottomPad - ((bottomPad - topPad) * (val - minVal)) / span;
  const zeroY = y(0);

  const stepPath = (item: Plan) =>
    item.period_states
      .map((s, idx) => (idx === 0 ? `M ${x(s.period)} ${y(s.cash_balance_inr)}` : `H ${x(s.period)} V ${y(s.cash_balance_inr)}`))
      .join(' ');

  const areaPath = (item: Plan) =>
    `${stepPath(item)} L ${x(item.period_states[item.period_states.length - 1].period)} ${zeroY} L ${x(0)} ${zeroY} Z`;

  const inspectPeriod = hoveredPeriod ?? period;
  const activeState = plan.period_states[inspectPeriod] ?? plan.period_states[period];
  const origState = original?.period_states[inspectPeriod];

  const minCash = plan.metrics.min_cash_balance_inr;
  const minState = plan.period_states.find((s) => s.cash_balance_inr === minCash);

  const ticks = [maxVal, Math.round(maxVal / 2), 0];

  return (
    <figure className={`cash-chart${compact ? ' is-compact' : ''}`}>
      <figcaption>
        <span>Period-end cash balance</span>
        {original && (
          <span className="chart-key">
            <i />Original <i />Revised
          </span>
        )}
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Replayed period-end cash balance with zero reference">
        {ticks.map((tick) => {
          const ty = y(tick);
          return (
            <g key={tick}>
              <line
                x1={left}
                x2={right}
                y1={ty}
                y2={ty}
                stroke={tick === 0 ? '#8c9997' : '#edf0f1'}
                strokeDasharray={tick === 0 ? '3 3' : undefined}
              />
              <text x={left - 6} y={ty + 3} textAnchor="end" className="axis-label">
                {rupees(tick)}
              </text>
            </g>
          );
        })}

        <path d={areaPath(plan)} fill="#287a5818" />
        {original && <path d={stepPath(original)} stroke="#7f8ba1" strokeWidth="1.75" strokeDasharray="4 2" fill="none" />}
        <path d={stepPath(plan)} stroke="#245e50" strokeWidth="2.2" fill="none" />

        {minState && (
          <circle
            cx={x(minState.period)}
            cy={y(minState.cash_balance_inr)}
            r="3.2"
            fill="#b77924"
            stroke="#fff"
            strokeWidth="1"
          />
        )}

        {activeState && (
          <>
            <line x1={x(inspectPeriod)} x2={x(inspectPeriod)} y1={topPad} y2={bottomPad} stroke="#8ba099" strokeDasharray="2 3" />
            <circle cx={x(inspectPeriod)} cy={y(activeState.cash_balance_inr)} r="4" fill="#245e50" stroke="#fff" strokeWidth="1.5" />
          </>
        )}

        {plan.period_states.map((s) => (
          <rect
            key={s.period}
            x={x(s.period) - (right - left) / (2 * Math.max(1, last))}
            y={topPad}
            width={(right - left) / Math.max(1, last)}
            height={bottomPad - topPad}
            fill="transparent"
            style={{ cursor: onSelectPeriod ? 'pointer' : 'default' }}
            onMouseEnter={() => setHoveredPeriod(s.period)}
            onMouseLeave={() => setHoveredPeriod(null)}
            onClick={() => onSelectPeriod?.(s.period)}
          />
        ))}

        <text x={left} y={height - 6} className="axis-label">
          P0 (0 mo)
        </text>
        <text x={(left + right) / 2} y={height - 6} textAnchor="middle" className="axis-label">
          Min headroom: {rupees(minCash)}
        </text>
        <text x={right} y={height - 6} textAnchor="end" className="axis-label">
          P{last} ({last * monthSize} mo)
        </text>
      </svg>

      {activeState && (
        <div className="chart-tooltip-bar" aria-live="polite">
          <span>
            <strong>P{inspectPeriod}</strong> ({inspectPeriod * monthSize} mo)
          </span>
          <span>Cash: <strong>{rupees(activeState.cash_balance_inr)}</strong></span>
          {origState && <span>Orig: {rupees(origState.cash_balance_inr)}</span>}
          {activeState.construction_expenditure_inr > 0 && (
            <span>Spend: {rupees(activeState.construction_expenditure_inr)}</span>
          )}
          {activeState.sale_revenue_inr > 0 && <span>Rev: +{rupees(activeState.sale_revenue_inr)}</span>}
        </div>
      )}
    </figure>
  );
}

export function CumulativeFinanceChart({ plan, period }: { plan: Plan; period: number }) {
  const states = plan.period_states;
  let cumExp = 0;
  let cumRev = 0;
  const series = states.map((s) => {
    cumExp += s.construction_expenditure_inr;
    cumRev += s.sale_revenue_inr;
    return { period: s.period, cumExp, cumRev };
  });

  const maxVal = Math.max(1, ...series.map((d) => Math.max(d.cumExp, d.cumRev)));
  const last = Math.max(1, states.length - 1);
  const left = 48;
  const right = 342;
  const topPad = 14;
  const bottomPad = 100;
  const width = 360;
  const height = 126;

  const x = (t: number) => left + ((right - left) * t) / last;
  const y = (val: number) => bottomPad - ((bottomPad - topPad) * val) / maxVal;

  const expPath = series.map((d, i) => `${i === 0 ? 'M' : 'L'} ${x(d.period)} ${y(d.cumExp)}`).join(' ');
  const revPath = series.map((d, i) => `${i === 0 ? 'M' : 'L'} ${x(d.period)} ${y(d.cumRev)}`).join(' ');

  return (
    <figure className="cash-chart">
      <figcaption>
        <span>Cumulative expenditure vs realized revenue</span>
        <span className="chart-key">
          <i className="exp-dot" />Expenditure <i className="rev-dot" />Realized revenue
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Cumulative expenditure versus realized sale revenue">
        {[maxVal, Math.round(maxVal / 2), 0].map((tick) => (
          <g key={tick}>
            <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} stroke="#edf0f1" />
            <text x={left - 6} y={y(tick) + 3} textAnchor="end" className="axis-label">
              {rupees(tick)}
            </text>
          </g>
        ))}
        <path d={expPath} stroke="#a8584b" strokeWidth="2" fill="none" />
        <path d={revPath} stroke="#245e50" strokeWidth="2" fill="none" />
        <line x1={x(period)} x2={x(period)} y1={topPad} y2={bottomPad} stroke="#8ba099" strokeDasharray="2 3" />
        <text x={left} y={height - 6} className="axis-label">Period 0</text>
        <text x={right} y={height - 6} textAnchor="end" className="axis-label">Period {last}</text>
      </svg>
    </figure>
  );
}

export function CrewAndRehabChart({ plan, period }: { plan: Plan; period: number }) {
  const maxCrews = Math.max(1, plan.max_parallel_crews ?? 1);
  const states = plan.period_states;
  const last = Math.max(1, states.length - 1);
  const left = 36;
  const right = 342;
  const topPad = 14;
  const bottomPad = 92;
  const width = 360;
  const height = 114;
  const barW = Math.max(6, (right - left) / Math.max(1, states.length) - 3);
  const x = (t: number) => left + ((right - left) * t) / Math.max(1, last);
  const yCrew = (c: number) => bottomPad - ((bottomPad - topPad) * c) / maxCrews;

  const current = states[period];
  const usedAtPeriod = current ? maxCrews - current.available_crews : 0;
  const totalBuiltAtPeriod = current ? (totalHousing(current.housing_capacity) ?? 0) : 0;

  return (
    <figure className="cash-chart">
      <figcaption>
        <span>Crew utilization ({usedAtPeriod}/{maxCrews} at P{period})</span>
        <span className="chart-key">Cap: {number(totalBuiltAtPeriod)} units</span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Construction crew utilization across planning periods">
        <line x1={left} x2={right} y1={yCrew(maxCrews)} y2={yCrew(maxCrews)} stroke="#d5dcd6" strokeDasharray="3 3" />
        <line x1={left} x2={right} y1={bottomPad} y2={bottomPad} stroke="#d5dcd6" />
        <text x={left - 5} y={yCrew(maxCrews) + 3} textAnchor="end" className="axis-label">{maxCrews}</text>
        <text x={left - 5} y={bottomPad + 3} textAnchor="end" className="axis-label">0</text>
        {states.map((s) => {
          const used = Math.max(0, maxCrews - s.available_crews);
          const barTop = yCrew(used);
          const barH = Math.max(0, bottomPad - barTop);
          const isCurrent = s.period === period;
          return (
            <rect
              key={s.period}
              x={x(s.period) - barW / 2}
              y={barTop}
              width={barW}
              height={barH}
              rx={1.5}
              fill={isCurrent ? '#245e50' : '#95b7aa'}
            />
          );
        })}
        <text x={left} y={height - 4} className="axis-label">P0</text>
        <text x={right} y={height - 4} textAnchor="end" className="axis-label">P{last}</text>
      </svg>
    </figure>
  );
}
