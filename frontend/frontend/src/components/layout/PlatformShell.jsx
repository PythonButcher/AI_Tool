import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HelpOverlayProvider } from '../../context/HelpOverlayContext';
import { MuiThemeContext } from '../../context/MuiThemeContext';
import { WarehouseProvider } from '../../context/WarehouseContext';
import PlatformHub, { PlatformLanding } from './PlatformHub';
import { DatastreamAccountProvider, isReader, useDatastreamAccount } from './DatastreamAccount';
import AdminPortal from './AdminPortal';
import { DEVSTREAM_WORKSPACE_ID } from './workspacePortal';

const APP_PARAMETER = 'app';
const DEVSTREAM_APP = 'devstream';
const LEGACY_DEVSTREAM_APP = 'datastream';
const LOCAL_HUB_HOSTS = new Set(['localhost', '127.0.0.1']);

function isDevstream(href) {
  const app = new URL(href).searchParams.get(APP_PARAMETER);
  return app === DEVSTREAM_APP || app === LEGACY_DEVSTREAM_APP;
}

function platformHref(href, openDevstream) {
  const url = new URL(href);
  if (openDevstream) url.searchParams.set(APP_PARAMETER, DEVSTREAM_APP);
  else if (isDevstream(href) || url.searchParams.get(APP_PARAMETER) === 'admin') url.searchParams.delete(APP_PARAMETER);
  return url.href;
}

export default function PlatformShell({ Workspace }) {
  const hostname = window.location.hostname;
  if (!LOCAL_HUB_HOSTS.has(hostname)) return <PlatformRoutes Workspace={Workspace} />;
  const portalUrl = `http://${hostname}:${process.env.REACT_APP_DATASTREAM_PORTAL_PORT || '5174'}/`;
  return <DatastreamAccountProvider portalUrl={portalUrl}><PlatformRoutes Workspace={Workspace} /></DatastreamAccountProvider>;
}

function PlatformRoutes({ Workspace }) {
  const account = useDatastreamAccount();
  const [href, setHref] = useState(() => window.location.href);
  const reader = isReader(account?.session);
  const wantsAdmin = new URL(href).searchParams.get(APP_PARAMETER) === 'admin';
  const canAdmin = account?.status === 'ready' && account.session?.can_admin === true;
  const checking = account?.status === 'checking';
  const signedOut = Boolean(account && !account.session);
  const canOpenWorkspace = !signedOut && !reader;
  const showWorkspace = canOpenWorkspace && isDevstream(href);
  const view = checking ? 'checking' : signedOut ? 'landing' : showWorkspace ? 'workspace'
    : wantsAdmin && canAdmin ? 'admin' : 'hub';
  const [hasOpenedWorkspace, setHasOpenedWorkspace] = useState(() => isDevstream(href));
  const workspaceRef = useRef(null);
  const pageHeadingRef = useRef(null);
  const previousView = useRef(view);
  const lastWorkspaceFocus = useRef(null);

  const syncLocation = useCallback(() => {
    const nextHref = window.location.href;
    if (isDevstream(nextHref)) {
      setHasOpenedWorkspace(true);
    } else if (workspaceRef.current?.contains(document.activeElement)) {
      lastWorkspaceFocus.current = document.activeElement;
    }
    setHref(nextHref);
  }, []);

  useEffect(() => {
    window.addEventListener('popstate', syncLocation);
    window.addEventListener('hashchange', syncLocation);
    return () => {
      window.removeEventListener('popstate', syncLocation);
      window.removeEventListener('hashchange', syncLocation);
    };
  }, [syncLocation]);

  useEffect(() => {
    document.title = showWorkspace ? 'Devstream | Datastream' : view === 'admin' ? 'Admin Portal | Datastream' : 'Datastream';
  }, [showWorkspace, view]);

  useEffect(() => {
    if (checking) return;
    if (!canOpenWorkspace) {
      setHasOpenedWorkspace(false);
      lastWorkspaceFocus.current = null;
    }
    if (!(wantsAdmin && !canAdmin) && !(isDevstream(href) && !canOpenWorkspace)) return;
    const safeHref = platformHref(href, false);
    window.history.replaceState(null, '', safeHref);
    setHref(safeHref);
  }, [href, checking, canOpenWorkspace, wantsAdmin, canAdmin]);

  useEffect(() => {
    const from = previousView.current;
    if (from === view) return;
    previousView.current = view;

    if (view !== 'workspace') {
      if (from !== 'checking') pageHeadingRef.current?.focus();
      return;
    }

    lastWorkspaceFocus.current?.focus();
    if (!workspaceRef.current?.contains(document.activeElement)) {
      workspaceRef.current?.querySelector('main')?.focus();
    }
  }, [view]);

  function handleNavigation(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    event.preventDefault();
    window.history.pushState(null, '', event.currentTarget.href);
    syncLocation();
  }

  const hubLink = { href: platformHref(href, false), onClick: handleNavigation };
  const devstreamLink = { href: platformHref(href, true), onClick: handleNavigation };
  const links = { devstream: devstreamLink };
  if (canAdmin) {
    const destination = new URL(href);
    destination.searchParams.set(APP_PARAMETER, 'admin');
    links.admin = { href: destination.href, onClick: handleNavigation };
  }
  const hostname = new URL(href).hostname;
  if (account?.portalUrl) links['publishing-portal'] = { href: account.portalUrl };
  if (account?.session) {
    links.slipstream = { href: `http://${hostname}:${process.env.REACT_APP_DATASTREAM_SLIPSTREAM_PORT || '5173'}/` };
    const contextLedgerPort = process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT;
    if (contextLedgerPort) links['context-ledger'] = { href: `http://${hostname}:${contextLedgerPort}/` };
  }

  return (
    <MuiThemeContext workspaceVisible={showWorkspace}>
      {checking && <main className="platform-session-check" aria-busy="true"><p role="status">Checking Datastream sign-in…</p></main>}
      {view === 'landing' && <PlatformLanding headingRef={pageHeadingRef} />}
      {view === 'hub' && <PlatformHub links={links} headingRef={pageHeadingRef} />}
      {view === 'admin' && <AdminPortal key={account.session.csrf_token} hubLink={hubLink} headingRef={pageHeadingRef} />}
      {/* Keep open tools and working data mounted as the publisher moves between Devstream and the Hub. */}
      {canOpenWorkspace && hasOpenedWorkspace && (
        <div key={account?.session?.actor_id} id={DEVSTREAM_WORKSPACE_ID} ref={workspaceRef} hidden={!showWorkspace}>
          <WarehouseProvider>
            <HelpOverlayProvider>
              <Workspace platformHubLink={hubLink} />
            </HelpOverlayProvider>
          </WarehouseProvider>
        </div>
      )}
    </MuiThemeContext>
  );
}
