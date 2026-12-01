import { ArrowRight, Boxes, CalendarDays, ChartNoAxesCombined, ChevronRight, FileBarChart2, Search, Star, Wallet, X } from 'lucide-react';
import { catalog, expenseReport, formatDate, reportPath } from './fixtures.js';
import { Link, navigate } from './navigation.jsx';
import SpendChart from './SpendChart.jsx';

export const collectionIcons = { Finance: Wallet, Operations: Boxes, Commercial: ChartNoAxesCombined };

export function libraryHref(collection = '', query = '') {
  const params = new URLSearchParams();
  if (collection) params.set('collection', collection);
  if (query) params.set('q', query);
  return params.size ? '/?' + params : '/';
}

function FeaturedReport() {
  return (
    <section className="featured" aria-labelledby="featured-title">
      <div className="feature-overview">
        <div className="feature-kicker"><Star size={15} /> Featured report</div>
        <h2 id="featured-title">{expenseReport.title}</h2>
        <p>{expenseReport.description}</p>
        <div className="feature-action">
          <Link href={reportPath} className="button feature-button">Open report <ArrowRight size={16} /></Link>
          <span className="feature-date"><CalendarDays size={15} /> As of {formatDate(expenseReport.asOf)}</span>
        </div>
      </div>
      <SpendChart featured series={expenseReport.periods} />
    </section>
  );
}

export default function Library({ collection, query }) {
  const term = query.trim().toLowerCase();
  const visible = catalog.filter(item => (!collection || item.collection === collection) &&
    [item.title, item.collection, item.description, item.cadence].some(value => value.toLowerCase().includes(term)));
  const updateSearch = (value) => navigate(libraryHref(collection, value), { replace: true });
  return (
    <>
      <header className="page-heading">
        <h1 tabIndex="-1">{collection ? collection + ' collection' : 'Report library'}</h1>
        <p>{collection ? 'Reports in the ' + collection.toLowerCase() + ' collection.' : 'Browse financial, operational and commercial reports.'}</p>
      </header>
      {!collection && !term && <FeaturedReport />}
      <section className="catalog" aria-labelledby="catalog-heading">
        <div className="catalog-tools">
          <div className="section-title"><h2 id="catalog-heading">{term ? 'Search results' : collection ? 'Collection reports' : 'All reports'}</h2>
            <span className="count" role="status" aria-label={visible.length + ' reports'}>{visible.length}</span>
          </div>
          <label className="search-field"><Search size={17} /><input aria-label="Search reports" type="search" placeholder="Search reports…" value={query} onChange={event => updateSearch(event.target.value)} /></label>
        </div>
        {visible.length ? <div className="catalog-list">
          <div className="catalog-row table-head" aria-hidden="true"><span>Report name</span><span>Collection</span><span>Frequency</span><span>Availability</span><span /></div>
          <ul aria-label="Reports">{visible.map(item => {
            const available = item.id === expenseReport.id;
            const Icon = collectionIcons[item.collection] || FileBarChart2;
            return <li key={item.id} className={'catalog-row' + (available ? ' available-row' : '')}>
              <div className="catalog-title"><span className={'icon-tile ' + item.collection.toLowerCase()}><Icon size={21} /></span>
                <div><h3>{available ? <Link href={reportPath}>{item.title}</Link> : item.title}</h3><p>{item.description}</p></div>
              </div>
              <span className="collection-cell">{item.collection}</span><span className="cadence-cell">{item.cadence}</span>
              <span className="compact-meta">{item.collection} · {item.cadence}</span>
              <span className={'availability ' + (available ? 'ready' : '')}>{available ? 'Sample report' : 'Catalog only'}</span>
              {available && <ChevronRight className="row-chevron" size={16} aria-hidden="true" />}
            </li>;
          })}</ul>
        </div> : <div className="empty-state">
          <Search size={24} /><h3>No matching reports</h3><p>Try another report name or collection.</p>
          <button className="button secondary" onClick={() => navigate(libraryHref(collection), { replace: true })}><X size={15} /> Clear search</button>
        </div>}
        {visible.some(item => !item.asOf) && <p className="catalog-note">Catalog-only entries are placeholders without report data.</p>}
      </section>
    </>
  );
}
