import { BarChart3, CalendarDays, ChevronDown, LayoutDashboard, Printer, Table2 } from 'lucide-react';
import { formatDate, money, reportPath } from './fixtures.js';
import { Link, navigate } from './navigation.jsx';
import SpendChart from './SpendChart.jsx';

const modes = { dashboard: LayoutDashboard, table: Table2, print: Printer };
const modeHref = (mode, period) => reportPath + '?' + new URLSearchParams({ mode, period });
const titleCase = (value) => value[0].toUpperCase() + value.slice(1);

function ExpenseTable({ period }) {
  return <div className="table-scroll" role="region" aria-label="Expense detail, scroll horizontally if needed" tabIndex="0">
    <table className="expense-table">
      <caption className="sr-only">Operating expenses by cost center for {period.name}, in US dollars</caption>
      <thead><tr><th scope="col">Cost center</th><th scope="col">Actual</th><th scope="col">Budget</th><th scope="col">Budget remaining</th></tr></thead>
      <tbody>{period.rows.map(row =>
        <tr key={row.code}><th scope="row">{row.name}<small>{row.code}</small></th><td>{money(row.actual)}</td><td>{money(row.budget)}</td><td>{money(row.remaining)}</td></tr>
      )}</tbody>
      <tfoot><tr><th scope="row">Total</th><td>{money(period.actual)}</td><td>{money(period.budget)}</td><td>{money(period.remaining)}</td></tr></tfoot>
    </table>
  </div>;
}

function Dashboard({ period, periods }) {
  const largest = Math.max(...period.rows.map(row => row.actual));
  const utilization = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 }).format(period.actual / period.budget);
  return <section aria-label="Dashboard view">
    <dl className="metrics">
      <div><dt>Actual spend</dt><dd>{money(period.actual)}</dd><small>{period.name}</small></div>
      <div><dt>Budget</dt><dd>{money(period.budget)}</dd><small>Across {period.rows.length} cost centers</small></div>
      <div><dt>Budget remaining</dt><dd>{money(period.remaining)}</dd><small>{utilization} of budget used</small></div>
    </dl>
    <div className="report-panels">
      <section className="report-panel"><SpendChart series={periods.filter(p => p.id <= period.id)} /></section>
      <section className="report-panel" aria-labelledby="spend-breakdown"><div className="panel-heading"><h2 id="spend-breakdown">Spend by cost center</h2><span>USD</span></div>
        <ul className="breakdown">{period.rows.map(row => <li key={row.code}>
          <span>{row.name}</span><strong>{money(row.actual)}</strong>
          <div aria-hidden="true"><i style={{ width: (row.actual / largest * 100) + '%' }} /></div>
        </li>)}</ul>
      </section>
    </div>
  </section>;
}

function PrintSheet({ report, period }) {
  return <article className="paper" aria-label="Printable expense statement">
    <header className="paper-brand"><img src="/stream-mark.png" width="24" height="24" alt="" /> Datastream <span>{report.collection}</span></header>
    <h2>{report.title}</h2>
    <p className="paper-period">{period.name} · Sample report</p>
    <div className="paper-meta"><span>As of {formatDate(report.asOf)}</span><span>{report.owner} · USD</span></div>
    <ExpenseTable period={period} />
    <footer>Local fixture data · Budget remaining equals budget less actual spend.</footer>
  </article>;
}

export default function Report({ report, params }) {
  const { periods } = report;
  const requestedMode = params.get('mode');
  const mode = Object.hasOwn(modes, requestedMode) ? requestedMode : 'dashboard';
  const period = periods.find(p => p.id === params.get('period')) || periods.at(-1);
  return <div className={'report mode-' + mode}>
    <div className="screen-report">
      <header className="page-heading report-heading">
        <div className="report-category"><BarChart3 size={15} /> {report.collection} <span> / </span> Sample report</div>
        <h1 tabIndex="-1">{report.title}</h1>
        <p>{report.description}</p>
        <p className="report-meta"><CalendarDays size={15} /> As of {formatDate(report.asOf)}<span>·</span>{report.owner}<span>·</span>USD</p>
      </header>
      <div className="report-toolbar">
        <nav className="modes" aria-label="Report mode">{Object.entries(modes).map(([name, Icon]) =>
          <Link key={name} href={modeHref(name, period.id)} aria-current={mode === name ? 'page' : undefined}>
            <Icon size={16} /> {titleCase(name)}
          </Link>)}</nav>
        <label className="period-select">Period <span><select value={period.id} onChange={event => navigate(modeHref(mode, event.target.value))}>
          {periods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select><ChevronDown size={15} /></span>
        </label>
      </div>
      <span className="sr-only" role="status">{titleCase(mode)} view for {period.name}</span>
      {mode === 'dashboard' && <Dashboard period={period} periods={periods} />}
      {mode === 'table' && <section className="detail-panel" aria-labelledby="expense-detail">
        <div className="panel-heading"><h2 id="expense-detail">Expense detail</h2><span>{period.rows.length} cost centers · USD</span></div>
        <ExpenseTable period={period} /></section>}
      {mode === 'print' && <div className="print-tools"><h2>Print preview</h2>
        <button className="button secondary" onClick={() => window.print()}><Printer size={16} /> Print report</button></div>}
    </div>
    <PrintSheet period={period} report={report} />
  </div>;
}
