import { useId } from 'react';
import { money } from './fixtures.js';

// Keep type and tick labels in HTML so they remain legible when the plot narrows.
export default function SpendChart({ series, featured = false }) {
  const id = useId().replaceAll(':', '');
  const values = series.flatMap(({ actual, budget }) => [actual, budget]);
  const min = Math.floor((Math.min(...values) - 1000) / 10000) * 10000;
  const max = Math.ceil((Math.max(...values) + 1000) / 10000) * 10000;
  const x = (i) => series.length === 1 ? 50 : (i / (series.length - 1)) * 100;
  const y = (value) => 100 - (value - min) / (max - min) * 100;
  const points = (field) => series.map((point, i) => `${x(i)},${y(point[field])}`).join(' ');
  const ticks = [max, (max + min) / 2, min];
  const end = series.at(-1);
  return (
    <figure className={'spend-chart' + (featured ? ' featured-chart' : '')}>
      <figcaption>
        <span className="chart-name">{featured ? 'Expense trend' : 'Spend trend'}</span>
        <span className="chart-unit">USD · {end.id.slice(0, 4)}</span>
      </figcaption>
      <div className="plot-layout">
        <div className="y-labels" aria-hidden="true">{ticks.map(t => <span key={t}>${t / 1000}k</span>)}</div>
        <div className="plot" role="img" aria-label={series.map(p => `${p.name}, actual ${money(p.actual)}, budget ${money(p.budget)}`).join('. ')}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-actual)" stopOpacity=".30" />
              <stop offset="100%" stopColor="var(--chart-actual)" stopOpacity="0" />
            </linearGradient></defs>
            {ticks.map((tick) => <line key={tick} x1="0" x2="100" y1={y(tick)} y2={y(tick)} className="gridline" />)}
            <polygon points={`${x(0)},100 ${points('actual')} ${x(series.length - 1)},100`} fill={`url(#${id})`} />
            <polyline className="budget-line" points={points('budget')} />
            <polyline className="actual-line" points={points('actual')} />
          </svg>
          {series.map((point, i) => <span key={point.id} aria-hidden="true" className="plot-dot" style={{ left: x(i) + '%', top: y(point.actual) + '%' }} />)}
          {series.length === 1 && <span aria-hidden="true" className="plot-dot budget-dot" style={{ left: '50%', top: y(end.budget) + '%' }} />}
        </div>
        <div aria-hidden="true" className={'x-labels' + (series.length === 1 ? ' single' : '')}>{series.map(p => <span key={p.id}>{p.label}</span>)}</div>
      </div>
      <div className="chart-legend" aria-hidden="true"><span>Actual</span><span>Budget</span></div>
    </figure>
  );
}
