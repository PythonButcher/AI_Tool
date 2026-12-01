import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, ChevronRight, Database, Folder, Home, LibraryBig, Menu, Moon, PanelLeftClose, SearchX, Sun } from 'lucide-react';
import Library, { collectionIcons, libraryHref } from './Library.jsx';
import Report from './Report.jsx';
import { expenseReport, reportPath } from './fixtures.js';
import { Link, useLocation } from './navigation.jsx';
import './styles.css';

function Sidebar({ activeCollection, isLibrary, onSelect, open }) {
  return <aside id="workspace-nav" className={'sidebar' + (open ? ' sidebar-open' : '')}>
    <nav aria-label="Workspace navigation">
      <p className="nav-label">Workspace</p>
      <Link className="nav-link" href="/" aria-current={isLibrary && !activeCollection ? 'page' : undefined} onClick={onSelect}>
        <LibraryBig size={18} /> Report library
      </Link>
      <p className="nav-label collection-heading">Collections</p>
      {Object.keys(collectionIcons).map(name =>
        <Link className="nav-link" key={name} href={libraryHref(name)} onClick={onSelect} aria-current={isLibrary && activeCollection === name ? 'page' : undefined}>
          <Folder size={17} /> {name}
        </Link>)}
    </nav>
    <div className="workspace-label"><Database size={18} /><div><strong>Sample workspace</strong><span>Local fixture data</span></div></div>
  </aside>;
}

function Missing({ report }) {
  return <section className="missing">
    <span className="icon-tile"><SearchX size={25} /></span>
    <h1 tabIndex="-1">{report ? 'Report unavailable' : 'Page not found'}</h1>
    <p>{report ? 'This link does not match an available sample report.' : 'This address does not match a page in the portal.'}</p>
    <Link href="/" className="button secondary"><ArrowLeft size={16} /> Back to Library</Link>
  </section>;
}

function App() {
  const url = useLocation();
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const isLibrary = path === '/';
  const isReport = path === reportPath;
  const requestedCollection = url.searchParams.get('collection');
  const collection = Object.hasOwn(collectionIcons, requestedCollection) ? requestedCollection : '';
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);
  const main = useRef(null);
  const lastPage = useRef(path + collection);
  const pageKey = path + collection;
  const title = isReport ? expenseReport.title : isLibrary ? collection || 'Report library' : 'Unavailable';

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch { /* In-memory theme stays active. */ }
  }, [theme]);

  useLayoutEffect(() => {
    document.title = title + ' · Datastream Publishing Portal';
    if (lastPage.current === pageKey) return;
    lastPage.current = pageKey;
    setMenuOpen(false);
    main.current?.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pageKey, title]);

  useEffect(() => {
    if (!menuOpen) return;
    function escape(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [menuOpen]);

  function closeMenu() {
    if (menuOpen) {
      setMenuOpen(false);
      main.current?.querySelector('h1')?.focus();
    }
  }

  return <>
    <a href="#main" className="skip-link">Skip to content</a>
    <header className="appbar">
      <button className="icon-button mobile-menu" aria-label="Workspace navigation" aria-expanded={menuOpen} aria-controls="workspace-nav"
        ref={menuButton} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <PanelLeftClose size={21} /> : <Menu size={21} />}</button>
      <Link className="brand" href="/" aria-label="Datastream Publishing Portal home"><img src="/stream-mark.png" alt="" />Datastream</Link>
      <span className="brand-divider" /><span className="app-name">Publishing Portal</span>
      <button className="theme-button" aria-label={'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme'}
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}<span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
      </button>
    </header>
    <div className="workspace">
      <Sidebar isLibrary={isLibrary} activeCollection={collection} open={menuOpen} onSelect={closeMenu} />
      <main id="main" tabIndex="-1" ref={main}>
        <nav aria-label="Breadcrumb" className="breadcrumbs">
          <Home size={14} aria-hidden="true" /><span>Workspace</span><ChevronRight size={13} />
          {isLibrary && !collection ? <span aria-current="page">Library</span> : <><Link href="/">Library</Link><ChevronRight size={13} /><span aria-current="page">{title}</span></>}
        </nav>
        {isLibrary ? <Library collection={collection} query={url.searchParams.get('q') || ''} />
          : isReport ? <Report report={expenseReport} params={url.searchParams} /> : <Missing report={path.startsWith('/reports/')} />}
      </main>
    </div>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
