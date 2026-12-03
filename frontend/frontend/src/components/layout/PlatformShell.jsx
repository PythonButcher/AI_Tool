import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HelpOverlayProvider } from '../../context/HelpOverlayContext';
import { MuiThemeContext } from '../../context/MuiThemeContext';
import { WarehouseProvider } from '../../context/WarehouseContext';
import PlatformHub from './PlatformHub';
import { DatastreamAccountProvider, useDatastreamAccount } from './DatastreamAccount';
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
  else if (isDevstream(href)) url.searchParams.delete(APP_PARAMETER);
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
  const reader = account?.session?.can_publish === false;
  const checking = account?.status === 'checking';
  const showWorkspace = isDevstream(href) && !reader && !checking;
  const [hasOpenedWorkspace, setHasOpenedWorkspace] = useState(() => isDevstream(href));
  const workspaceRef = useRef(null);
  const hubHeadingRef = useRef(null);
  const previousView = useRef(showWorkspace);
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
    document.title = showWorkspace ? 'Devstream | Datastream' : 'Datastream';
  }, [showWorkspace]);

  useEffect(() => {
    if (!reader) return;
    setHasOpenedWorkspace(false);
    if (!isDevstream(href)) return;
    const safeHref = platformHref(href, false);
    window.history.replaceState(null, '', safeHref);
    setHref(safeHref);
  }, [href, reader]);

  useEffect(() => {
    if (previousView.current === showWorkspace) return;
    previousView.current = showWorkspace;

    if (!showWorkspace) {
      hubHeadingRef.current?.focus();
      return;
    }

    lastWorkspaceFocus.current?.focus();
    if (!workspaceRef.current?.contains(document.activeElement)) {
      workspaceRef.current?.querySelector('main')?.focus();
    }
  }, [showWorkspace]);

  function handleNavigation(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    event.preventDefault();
    window.history.pushState(null, '', event.currentTarget.href);
    syncLocation();
  }

  const hubLink = { href: platformHref(href, false), onClick: handleNavigation };
  const devstreamLink = { href: platformHref(href, true), onClick: handleNavigation };
  const links = { devstream: devstreamLink };
  const hostname = new URL(href).hostname;
  if (account?.portalUrl) links['publishing-portal'] = { href: account.portalUrl };
  if (account && (account.session || process.env.REACT_APP_ENABLE_LOCAL_SLIPSTREAM === 'true')) {
    links.slipstream = { href: `http://${hostname}:${process.env.REACT_APP_DATASTREAM_SLIPSTREAM_PORT || '5173'}/` };
  }

  return (
    <MuiThemeContext workspaceVisible={showWorkspace}>
      {checking && <main aria-busy="true"><p role="status">Checking Datastream sign-in…</p></main>}
      {!checking && !showWorkspace && <PlatformHub links={links} headingRef={hubHeadingRef} />}
      {/* Keep open tools and working data mounted across trips to the hub. */}
      {!checking && !reader && hasOpenedWorkspace && (
        <div id={DEVSTREAM_WORKSPACE_ID} ref={workspaceRef} hidden={!showWorkspace}>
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
