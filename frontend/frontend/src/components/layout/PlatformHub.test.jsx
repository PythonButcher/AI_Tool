import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '../../context/ThemeContext';
import PlatformHub from './PlatformHub';
import { HUB_PALETTE_STORAGE_KEY, PLATFORM_APPLICATIONS } from './platformHubData';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

test('Devstream is the only launchable app and planned entries explain their purpose', () => {
  render(<PlatformHub links={{ devstream: { href: '/?app=devstream' } }} />);

  const devstream = within(screen.getByRole('article', { name: 'Devstream' }));
  expect(devstream.getByText('Available')).toBeVisible();
  expect(devstream.getByRole('link', { name: 'Open Devstream' })).toHaveAttribute('href', '/?app=devstream');
  expect(screen.getAllByRole('link')).toHaveLength(1);

  const planned = [
    ['Slipstream', /documents.*source evidence/i],
    ['Context Ledger', /governed business context.*evidence/i],
    ['Publishing Portal', /private reports.*excel workbooks.*table snapshots/i],
  ];
  for (const [name, description] of planned) {
    const entry = within(screen.getByRole('article', { name }));
    expect(entry.getByText('Planned')).toBeVisible();
    expect(entry.getByText(description)).toBeVisible();
    expect(entry.queryByRole('link')).not.toBeInTheDocument();
    expect(entry.queryByRole('button')).not.toBeInTheDocument();
  }
});

test('supports switching light and dark mode and persisted color themes directly from the hub', () => {
  render(
    <ThemeProvider>
      <PlatformHub links={{ devstream: { href: '/?app=devstream' } }} />
    </ThemeProvider>
  );

  const main = screen.getByRole('main', { name: 'Datastream' });
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  expect(main).toHaveAttribute('data-hub-palette', 'mineral');

  const modeToggle = screen.getByRole('button', { name: 'Switch to light mode' });
  fireEvent.click(modeToggle);
  expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  expect(localStorage.getItem('theme')).toBe('light');
  expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();

  const emeraldBtn = screen.getByRole('button', { name: 'Emerald Tide color theme' });
  fireEvent.click(emeraldBtn);
  expect(main).toHaveAttribute('data-hub-palette', 'emerald');
  expect(emeraldBtn).toHaveAttribute('aria-pressed', 'true');
  expect(localStorage.getItem(HUB_PALETTE_STORAGE_KEY)).toBe('emerald');
});

test('exposes sign-in placeholder, interactive visuals, topic context, how-to guides, and roadmap tabs', () => {
  render(<PlatformHub links={{ devstream: { href: '/?app=devstream' } }} />);

  // Interactive visual switcher cycles editorial images
  expect(screen.getByRole('img', { name: /layered glass data planes/i })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Analytics & ML' }));
  expect(screen.getByRole('img', { name: /glass analytical bar clusters/i })).toBeVisible();

  // Sign-in roadmap placeholder opens and dismisses with Escape
  const signInBtn = screen.getByRole('button', { name: /Sign-in preview/i });
  fireEvent.click(signInBtn);
  const accountRegion = screen.getByRole('region', { name: 'Account and identity preview' });
  expect(within(accountRegion).getByText('Local workspace mode')).toBeVisible();
  expect(within(accountRegion).getByRole('button', { name: /Continue with Google \/ SSO/i })).toBeDisabled();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: 'Account and identity preview' })).not.toBeInTheDocument();
  expect(signInBtn).toHaveFocus();

  // Topic context buttons switch context panel
  const loginTopicBtn = screen.getByRole('button', { name: 'Login & Context Memory' });
  fireEvent.click(loginTopicBtn);
  expect(loginTopicBtn).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: /Authenticated workspaces and inspectable memory/i })).toBeVisible();

  // How-To Guides tab switches step-by-step playbooks
  fireEvent.click(screen.getByRole('tab', { name: 'How-To Guides' }));
  const mlGuideBtn = within(screen.getByRole('tabpanel', { name: 'How-To Guides' }))
    .getByRole('button', { name: /Local ML Studio/i });
  fireEvent.click(mlGuideBtn);
  expect(mlGuideBtn).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: /Train, benchmark, and export a local ML model/i })).toBeVisible();

  // Planned Roadmap tab displays future placeholders
  fireEvent.click(screen.getByRole('tab', { name: 'Planned Roadmap' }));
  expect(screen.getByRole('heading', { name: 'Sign-In, SSO & Access' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'AI Context Memory' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Live Business Model' })).toBeVisible();
});

test('information tabs support ArrowLeft, ArrowRight, Home, and End keyboard navigation', () => {
  render(<PlatformHub links={{ devstream: { href: '/?app=devstream' } }} />);

  const contextTab = screen.getByRole('tab', { name: 'Topic Context' });
  const guidesTab = screen.getByRole('tab', { name: 'How-To Guides' });
  const roadmapTab = screen.getByRole('tab', { name: 'Planned Roadmap' });

  expect(contextTab).toHaveAttribute('tabindex', '0');
  expect(guidesTab).toHaveAttribute('tabindex', '-1');
  expect(roadmapTab).toHaveAttribute('tabindex', '-1');

  contextTab.focus();
  fireEvent.keyDown(contextTab, { key: 'ArrowRight' });
  expect(guidesTab).toHaveFocus();
  expect(guidesTab).toHaveAttribute('aria-selected', 'true');
  expect(guidesTab).toHaveAttribute('tabindex', '0');
  expect(screen.getByRole('tabpanel', { name: 'How-To Guides' })).toBeVisible();

  fireEvent.keyDown(guidesTab, { key: 'ArrowRight' });
  expect(roadmapTab).toHaveFocus();
  expect(roadmapTab).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel', { name: 'Planned Roadmap' })).toBeVisible();

  // Wraps from last tab back to first on ArrowRight
  fireEvent.keyDown(roadmapTab, { key: 'ArrowRight' });
  expect(contextTab).toHaveFocus();
  expect(contextTab).toHaveAttribute('aria-selected', 'true');

  // Wraps from first tab back to last on ArrowLeft
  fireEvent.keyDown(contextTab, { key: 'ArrowLeft' });
  expect(roadmapTab).toHaveFocus();
  expect(roadmapTab).toHaveAttribute('aria-selected', 'true');

  // Home and End jump to first and last tabs
  fireEvent.keyDown(roadmapTab, { key: 'Home' });
  expect(contextTab).toHaveFocus();
  expect(contextTab).toHaveAttribute('aria-selected', 'true');

  fireEvent.keyDown(contextTab, { key: 'End' });
  expect(roadmapTab).toHaveFocus();
  expect(roadmapTab).toHaveAttribute('aria-selected', 'true');
});

test('applications suite renders aligned local launchers with accessible names, descriptions, and capability list', () => {
  render(
    <PlatformHub
      links={{
        devstream: { href: '/?app=devstream' },
        slipstream: { href: 'http://localhost:5173/' },
        'context-ledger': { href: 'http://localhost:5273/' },
        'publishing-portal': { href: 'http://localhost:5174/' },
      }}
    />
  );

  const appsRegion = within(screen.getByRole('region', { name: 'Platform applications' }));
  expect(appsRegion.getAllByRole('article')).toHaveLength(4);

  const devstream = within(appsRegion.getByRole('article', { name: 'Devstream' }));
  expect(devstream.getByText('Active studio')).toBeVisible();
  expect(devstream.getByText('Available')).toBeVisible();
  expect(devstream.getByRole('link', { name: 'Open Devstream' })).toHaveAttribute('href', '/?app=devstream');
  const tools = devstream.getByText('Studio tools');
  expect(tools.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(tools);
  expect(devstream.getByRole('list', { name: 'Devstream capabilities' })).toBeVisible();

  const expectedCompanions = [
    ['Slipstream', 'Document intelligence', 'http://localhost:5173/', /Launch-Slipstream-Desktop\.cmd/],
    ['Context Ledger', 'Governed context', 'http://localhost:5273/', /Context Ledger demo workspace/],
    ['Publishing Portal', 'Business reporting', 'http://localhost:5174/', /Publishing Portal and shared sign-in service/],
  ];

  for (const [name, eyebrow, href, startupPattern] of expectedCompanions) {
    const card = within(appsRegion.getByRole('article', { name }));
    expect(card.getByText(eyebrow)).toBeVisible();
    expect(card.getByText('Local')).toBeVisible();
    const noteButton = card.getByRole('button', { name: `Startup note for ${name}` });
    expect(noteButton).toHaveAttribute('aria-expanded', 'false');
    const link = card.getByRole('link', { name: `Open local ${name}` });
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(link).not.toHaveAttribute('target');
    expect(link).toHaveAccessibleDescription(startupPattern);
  }

  // Startup note button toggles open and closes with Escape
  const slipstreamNote = appsRegion.getByRole('button', { name: 'Startup note for Slipstream' });
  fireEvent.click(slipstreamNote);
  expect(slipstreamNote).toHaveAttribute('aria-expanded', 'true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(slipstreamNote).toHaveAttribute('aria-expanded', 'false');
});

test('larger application catalogs filter cleanly and stay on one non-nested grid', () => {
  const extraApps = [
    {
      id: 'lineage-explorer',
      name: 'Lineage Explorer',
      eyebrow: 'Provenance graph',
      description: 'Inspect upstream tables, semantic formulas, and published snapshot lineage.',
      featured: false,
      localLaunch: { startup: 'Start Lineage Explorer locally to browse provenance graphs.' },
    },
    {
      id: 'quality-watch',
      name: 'Quality Watch',
      eyebrow: 'Data observability',
      description: 'Track freshness checks, schema drift alerts, and validation rules across datasets.',
      featured: false,
      localLaunch: { startup: 'Start Quality Watch locally to review rule checks.' },
    },
    {
      id: 'metric-catalog',
      name: 'Metric Catalog & Governance Workbench',
      eyebrow: 'Semantic definitions',
      description: 'Review certified KPI definitions, owners, approval history, and calculation contracts shared across teams.',
      featured: false,
      localLaunch: { startup: 'Start Metric Catalog locally to inspect certified KPI contracts.' },
    },
    {
      id: 'evidence-vault',
      name: 'Evidence Vault',
      eyebrow: 'Source archive',
      description: 'Audit immutable document bundles attached to quarterly executive packs.',
      featured: false,
      localLaunch: { startup: 'Start Evidence Vault locally to verify archived source packets.' },
    },
    {
      id: 'schedule-runner',
      name: 'Schedule Runner',
      eyebrow: 'Automated refresh',
      description: 'Monitor recurring extraction jobs and snapshot publication windows.',
      featured: false,
    },
    {
      id: 'access-studio',
      name: 'Access Studio',
      eyebrow: 'Role governance',
      description: 'Preview workspace permissions and scoped reader memberships.',
      featured: false,
    },
    {
      id: 'intake-queue',
      name: 'Intake Queue',
      eyebrow: 'Batch onboarding',
      description: 'Triage newly uploaded vendor extracts before promoting them into Data Hub.',
      featured: false,
      localLaunch: { startup: 'Start Intake Queue locally to triage incoming files.' },
    },
  ];

  const applications = [...PLATFORM_APPLICATIONS, ...extraApps];
  const links = {
    devstream: { href: '/?app=devstream' },
    slipstream: { href: 'http://localhost:5173/' },
    'context-ledger': { href: 'http://localhost:5273/' },
    'publishing-portal': { href: 'http://localhost:5174/' },
    'lineage-explorer': { href: 'http://localhost:5180/' },
    'quality-watch': { href: 'http://localhost:5181/' },
    'metric-catalog': { href: 'http://localhost:5182/' },
    'evidence-vault': { href: 'http://localhost:5183/' },
    'intake-queue': { href: 'http://localhost:5186/' },
  };

  const { container } = render(<PlatformHub applications={applications} links={links} />);
  const appsRegion = within(screen.getByRole('region', { name: 'Platform applications' }));

  // 1 featured + 10 companion apps; grid uses width-driven tracks with no nested scroll box
  expect(appsRegion.getAllByRole('article')).toHaveLength(11);
  const grid = container.querySelector('.platform-hub__companions');
  expect(grid).toBeInTheDocument();
  expect(grid).not.toHaveAttribute('data-scrollable');
  expect(grid).not.toHaveAttribute('data-layout');

  // Filter input narrows the companion grid while keeping Devstream visible
  const filterInput = appsRegion.getByRole('searchbox', { name: 'Filter applications' });
  expect(appsRegion.getByText('Applications · 10')).toBeVisible();

  fireEvent.change(filterInput, { target: { value: 'governance' } });
  expect(appsRegion.getByText('Applications · 2 of 10')).toBeVisible();
  expect(appsRegion.getByRole('article', { name: 'Devstream' })).toBeVisible();
  expect(appsRegion.getByRole('article', { name: 'Metric Catalog & Governance Workbench' })).toBeVisible();
  expect(appsRegion.getByRole('article', { name: 'Access Studio' })).toBeVisible();
  expect(appsRegion.queryByRole('article', { name: 'Slipstream' })).not.toBeInTheDocument();

  // Escape clears the active filter
  fireEvent.keyDown(filterInput, { key: 'Escape' });
  expect(filterInput).toHaveValue('');
  expect(appsRegion.getAllByRole('article')).toHaveLength(11);

  // Empty filter state recovers via Clear filter button
  fireEvent.change(filterInput, { target: { value: 'nonexistent-app-xyz' } });
  expect(appsRegion.getByText(/No applications match/i)).toBeVisible();
  fireEvent.click(appsRegion.getByRole('button', { name: 'Clear filter' }));
  expect(filterInput).toHaveValue('');
  expect(appsRegion.getAllByRole('article')).toHaveLength(11);
});
