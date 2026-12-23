import { useEffect, useRef, useState, type ComponentType, type CSSProperties } from 'react';
import { ArrowRight, Award, Cable, ClipboardCheck, Columns3, CheckCircle2, ChevronLeft, ChevronRight, Download, FileText, Github, Globe, GraduationCap, History, LayoutDashboard, Menu, Moon, Network, Settings, Sun, Terminal, X } from 'lucide-react';
import logo from '../assets/ciena-logo.svg?inline';
import { type Route, type Skin, type Theme, isSkin, notify, skins, useStored } from './state';
import { Panel } from './components';
import { Guide, Cheatsheet, Changelog, Instructions } from './Guides';
import { L2Builder } from './L2Builder';
import { IpBuilder, SatBuilder } from './Tools';
import { ConfigReview } from './ConfigReview';
import { MultiCfgAgg } from './MultiCfgAgg';
import fontLicense from '../../reference/opendyslexic-0.92/OFL.txt?raw';
import thirdPartyNotices from 'virtual:license-notices';
import { CheatsheetIcon } from './CheatsheetIcon';
import { buildAgeDays, isStale } from '../lib/age.js';
import { desktopAvailable } from './DesktopTransport';
import { Websites } from './Websites';

const GITHUB_PROJECT = 'https://github.com/ciena/saos10-node-launchpad';
const SIDEBAR_MIN = 176;
const SIDEBAR_MAX = 360;
const clampSidebar = (width: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));

type Icon = ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>;
export interface Destination { id: Route; title: string; description: string; group: string; icon: Icon }
export const destinations: Destination[] = [
  { id: 'terms', title: 'SAOS fundamentals', description: 'Understand ports, flow points, forwarding domains and services.', group: 'Learn', icon: GraduationCap },
  { id: 'login', title: 'Initial login', description: 'Connect, secure access and prepare your first SAOS node.', group: 'Learn', icon: Terminal },
  { id: 'golden', title: 'Golden configs', description: 'Reusable starting points for a consistent node baseline.', group: 'Learn', icon: Award },
  { id: 'l2evc', title: 'L2 EVC builder', description: 'Build Ethernet services with a live, bidirectional packet walk.', group: 'Configure', icon: Cable },
  { id: 'l3ip', title: 'IP interface builder', description: 'Create routed interfaces, including VLAN and QinQ variants.', group: 'Configure', icon: Network },
  { id: 'sat', title: 'SAT benchmark', description: 'Configure generator and reflector nodes, then verify the service.', group: 'Validate', icon: CheckCircle2 },
  { id: 'validate', title: 'Config Validator', description: 'Review generated SAOS10 CLI and validate it against release- and platform-specific YANG.', group: 'Validate', icon: ClipboardCheck },
  { id: 'multicfg', title: 'MultiCFG Agg', description: 'Line up running configs from several nodes side by side and export them as a CSV.', group: 'Validate', icon: Columns3 },
  { id: 'cheatsheet', title: 'CLI cheatsheet', description: 'Find operational commands and keep your own field notes.', group: 'Validate', icon: CheatsheetIcon },
  { id: 'websites', title: 'Websites', description: 'Find Ciena support and public SAOS projects.', group: 'Explore', icon: Globe },
  { id: 'changelog', title: 'Changelog', description: 'See build revisions and timestamped additions to your CLI field notes.', group: 'Explore', icon: History },
  { id: 'instructions', title: 'Instructions', description: 'Read the project README and provide a self-contained guide for AI assistants.', group: 'Explore', icon: FileText },
];
function routeFromHash(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  if (path === 'design') return 'l2evc';
  return destinations.find(item => item.id === path)?.id || '';
}

export function App() {
  const [hash, setHash] = useState(() => location.hash);
  const route = routeFromHash(hash);
  // Existing releases stored theme as a plain string rather than JSON.
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const [skin, setSkin] = useStored<Skin>('ui-theme', 'modern', isSkin);
  const skinned = skin !== 'modern';
  const settings = useRef<HTMLDialogElement>(null);
  const [textSize, setTextSize] = useStored('text-size', 0, (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3);
  const [palette, setPalette] = useStored('palette', 'ciena', (v): v is string => ['ciena', 'ocean', 'orchid'].includes(String(v)));
  const [font, setFont] = useStored('font', 'default', (v): v is string => v === 'default' || v === 'opendyslexic');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useStored('sidebar-collapsed', false, (v): v is boolean => typeof v === 'boolean');
  const [savedSidebarWidth, setSavedSidebarWidth] = useStored('sidebar-width', 0,
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && (v === 0 || (v >= SIDEBAR_MIN && v <= SIDEBAR_MAX)));
  const [sidebarWidth, setSidebarWidth] = useState(savedSidebarWidth);
  const [defaultSidebarWidth, setDefaultSidebarWidth] = useState(() => window.matchMedia('(max-width: 1000px)').matches ? 190 : 228);
  const sidebar = useRef<HTMLElement>(null);
  const drag = useRef<{ startX: number; startWidth: number; width: number } | null>(null);
  const currentSidebarWidth = () => {
    const shell = sidebar.current?.parentElement;
    return shell ? parseFloat(getComputedStyle(shell).gridTemplateColumns) : 228;
  };
  const [message, setMessage] = useState('');
  const [savingHtml, setSavingHtml] = useState(false);
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const [ageDismissed, setAgeDismissed] = useStored('age-notice-dismissed', '', (v): v is string => typeof v === 'string');
  const showAgeNotice = isStale(__BUILD_DATE__) && ageDismissed !== __APP_VERSION__;
  const current = destinations.find(item => item.id === route);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 1000px)');
    const update = () => setDefaultSidebarWidth(query.matches ? 190 : 228);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!desktopAvailable()) return;
    let active = true;
    void Promise.resolve().then(() => window.snliDesktop!.version()).then(version => {
      if (typeof version !== 'string' || !version.trim()) throw new Error('Invalid desktop version');
      if (active) setDesktopVersion(`Desktop - v${version}`);
    }).catch(error => {
      console.error('Unable to read desktop version:', error);
      if (active) setDesktopVersion('Desktop version unavailable');
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const navigate = () => { setHash(location.hash); setMobileOpen(false); window.scrollTo(0, 0); };
    const show = (event: Event) => setMessage((event as CustomEvent<string>).detail);
    window.addEventListener('hashchange', navigate);
    window.addEventListener('snl-notify', show);
    return () => { window.removeEventListener('hashchange', navigate); window.removeEventListener('snl-notify', show); };
  }, []);
  useEffect(() => {
    if (hash.replace(/^#\/?/, '').split('?')[0] === 'design') {
      history.replaceState(null, '', `${location.pathname}${location.search}#/l2evc`);
      setHash(location.hash);
    }
  }, [hash]);
  useEffect(() => {
    try { localStorage.setItem('snl-theme', theme); } catch (error) { notify(`Theme preference could not be saved: ${String(error)}`); }
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.skin = skin;
    // Retro and Lord of the Rings have fixed palettes; the saved light/dark preference returns with Modern.
    document.documentElement.dataset.theme = skin === 'modern' ? theme : 'light';
  }, [theme, skin]);
  useEffect(() => {
    document.documentElement.style.setProperty('--text-scale', String([1, 1.125, 1.25, 1.5][textSize]));
    document.documentElement.dataset.palette = palette;
    document.documentElement.dataset.font = font;
  }, [textSize, palette, font]);
  useEffect(() => { document.title = `${current?.title || 'Start'} - Ciena SAOS Node Launchpad`; }, [current]);
  useEffect(() => {
    document.getElementById('view')?.focus({ preventScroll: true });
  }, [route]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 8000);
    return () => clearTimeout(timer);
  }, [message]);
  const navigation = <nav aria-label="Main navigation">
    <a href="#/" title="Overview" aria-current={route === '' ? 'page' : undefined} className="nav-home"><LayoutDashboard size={17} /><span>Overview</span></a>
    {['Learn', 'Configure', 'Validate', 'Explore'].map(group => <div className="nav-group" key={group}>
      <p className="nav-group-label">{group}</p>
      {destinations.filter(item => item.group === group).map(item => <a key={item.id} href={`#/${item.id}`} title={item.title}
        aria-current={route === item.id ? 'page' : undefined}><item.icon size={17} /><span>{item.title}</span></a>)}
    </div>)}
  </nav>;
  return <div className={`app-shell shell-workspace${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
    style={sidebarWidth ? { '--sidebar-width': `${sidebarWidth}px` } as CSSProperties : undefined}>
    <a className="skip-link" href="#main-content" onClick={e => { e.preventDefault(); document.getElementById('view')?.focus(); }}>Skip to content</a>
    <header className="app-header">
      <a className="brand" href="#/" aria-label="Ciena SAOS Node Launchpad home"><img src={logo} alt="Ciena" /><div>Ciena SAOS <span>Node Launchpad</span></div></a>
      <div className="header-separator" />
      <nav className="breadcrumbs" aria-label="Current path">
        {current ? <><span>{current.group}</span><ChevronRight size={12} aria-hidden="true" /><strong aria-current="page">{current.title}</strong></>
          : <strong aria-current="page">Overview</strong>}
      </nav>
      <div className="header-actions">
        {desktopAvailable() ? <>
          <button className="button primary download-html" disabled={savingHtml} title="Save standalone HTML"
            onClick={async () => {
              const bridge = window.snliDesktop;
              if (!bridge) return;
              setSavingHtml(true);
              try {
                if ((await bridge.saveStandalone()).saved) notify('Standalone HTML saved.');
              } catch (error) { notify(`Unable to save standalone HTML: ${String(error)}`); }
              finally { setSavingHtml(false); }
            }}><Download size={15} /><span>Download HTML</span></button>
          <button className="icon-button github-project" aria-label="GitHub project" title="GitHub project"
            onClick={() => {
              void window.snliDesktop?.openProject().catch(error => notify(`Unable to open GitHub project: ${String(error)}`));
            }}><Github size={19} aria-hidden="true" /></button>
        </> : <>
          <a className="button primary download-html" href={location.protocol === 'file:' ? location.href.split('#')[0] : `./saos10-node-launchpad-v${__APP_VERSION__}.html`}
            download={`saos10-node-launchpad-v${__APP_VERSION__}.html`} title="Download standalone HTML" onClick={e => {
              if (import.meta.env.DEV) { e.preventDefault(); notify('Run npm run package to create the offline HTML download.'); }
            }}><Download size={15} /><span>Download HTML</span></a>
          <a className="icon-button github-project" href={GITHUB_PROJECT} target="_blank" rel="noopener noreferrer"
            aria-label="GitHub project" title="GitHub project"><Github size={19} aria-hidden="true" /></a>
        </>}
        <button className="icon-button mobile-menu" aria-expanded={mobileOpen} aria-controls="app-navigation" aria-label="Toggle navigation"
          onClick={() => setMobileOpen(!mobileOpen)}>{mobileOpen ? <X size={19} /> : <Menu size={19} />}</button>
        <button className="icon-button" aria-label="Page settings" aria-haspopup="dialog" onClick={() => settings.current?.showModal()}><Settings size={19} /></button>
      </div>
    </header>
    <dialog ref={settings} className="settings-dialog" aria-labelledby="settings-title">
      <div className="flex items-center justify-between gap-3"><h2 id="settings-title">Page settings</h2>
        <form method="dialog"><button className="icon-button" aria-label="Close settings"><X size={18} /></button></form></div>
      <p className="entry-note my-4">Changes apply instantly and are remembered in this browser.</p>
      <div className="settings-grid">
        <label>Themes<select aria-label="Theme" value={skin} onChange={e => { if (isSkin(e.target.value)) setSkin(e.target.value); }}>
          {skins.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <div className="settings-size"><span>Text size</span><output>{['Standard - 100%', 'Comfort - 112.5%', 'Large - 125%', 'Extra large - 150%'][textSize]}</output>
          <input aria-label="Text size" type="range" min="0" max="3" step="1" value={textSize} onChange={e => setTextSize(Number(e.target.value))} />
          <div className="settings-size-labels" role="group" aria-label="Text size presets">
            {['Standard', 'Comfort', 'Large', 'Extra large'].map((label, index) =>
              <button key={label} type="button" aria-pressed={textSize === index} style={{ left: `${index * 100 / 3}%` }}
                onClick={() => setTextSize(index)}>{label}</button>)}
          </div>
        </div>
        <div><p className="settings-label mb-2">Light / dark mode</p><button className="button" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} aria-pressed={theme === 'dark'}
          disabled={skinned} aria-describedby={skinned ? 'skin-fixed-note' : undefined}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}{theme === 'dark' ? 'Dark mode' : 'Light mode'}</button>
          {skinned && <p id="skin-fixed-note" className="entry-note mt-2">The {skins.find(item => item.id === skin)?.label} theme has its own colors. Light / dark mode and color scheme apply to the Modern theme.</p>}</div>
        <label>Color scheme<select aria-label="Color scheme" value={palette} disabled={skinned} onChange={e => setPalette(e.target.value)}>
          <option value="ciena">Ciena - red & warm neutrals</option><option value="ocean">Ocean - blue & teal</option><option value="orchid">Orchid - purple & slate</option>
        </select></label>
        <label>Reading font<select aria-label="Reading font" value={font} onChange={e => setFont(e.target.value)}>
          <option value="default">Default - Aptos / system</option><option value="opendyslexic">OpenDyslexic</option>
        </select><span className="entry-note">Commands remain fixed-width. OpenDyslexic is included, including offline; no installation needed.</span></label>
      </div>
      <details className="mt-5"><summary>OpenDyslexic font license</summary><pre className="font-license">{fontLicense}</pre></details>
      <details className="mt-5"><summary>Project and web component licenses</summary><pre className="font-license">{thirdPartyNotices}</pre></details>
    </dialog>
    <aside ref={sidebar} id="app-navigation" className={`app-navigation ${mobileOpen ? 'is-open' : ''}`}>
      <div className="sidebar-controls">
        <button type="button" className="icon-button sidebar-toggle" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={sidebarCollapsed}
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}>{sidebarCollapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}</button>
      </div>
      <div className="sidebar-scroll">
        {navigation}
      </div>
      {!sidebarCollapsed && <div className="sidebar-resize" role="separator" aria-label="Resize sidebar" aria-orientation="vertical"
        aria-controls="app-navigation" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={sidebarWidth || defaultSidebarWidth}
        tabIndex={0} onKeyDown={event => {
          const currentWidth = currentSidebarWidth();
          const next = event.key === 'Home' ? SIDEBAR_MIN : event.key === 'End' ? SIDEBAR_MAX
            : event.key === 'ArrowLeft' ? currentWidth - 10 : event.key === 'ArrowRight' ? currentWidth + 10 : null;
          if (next === null) return;
          event.preventDefault();
          const width = clampSidebar(next);
          setSidebarWidth(width); setSavedSidebarWidth(width);
        }} onPointerDown={event => {
          if (event.button !== 0) return;
          const width = currentSidebarWidth();
          drag.current = { startX: event.clientX, startWidth: width, width };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }} onPointerMove={event => {
          if (!drag.current) return;
          drag.current.width = clampSidebar(drag.current.startWidth + event.clientX - drag.current.startX);
          setSidebarWidth(drag.current.width);
        }} onPointerUp={() => {
          if (!drag.current) return;
          setSavedSidebarWidth(drag.current.width);
          drag.current = null;
        }} onPointerCancel={() => {
          if (!drag.current) return;
          setSidebarWidth(savedSidebarWidth);
          drag.current = null;
        }} onLostPointerCapture={() => {
          if (!drag.current) return;
          setSidebarWidth(savedSidebarWidth);
          drag.current = null;
        }} />}
    </aside>
    <main id="view" tabIndex={-1} className="app-main">
      {skinned && <ThemeBanner skin={skin} />}
      {showAgeNotice && <div className="age-notice" role="note">
        <span>This copy (v{__APP_VERSION__}, built {__BUILD_DATE__}) is {buildAgeDays(__BUILD_DATE__)} days old. Ask your Ciena contact for the latest version.</span>
        <button className="icon-button" aria-label="Dismiss version age notice" onClick={() => setAgeDismissed(__APP_VERSION__)}><X size={16} /></button>
      </div>}
      {route === '' && <Home />}
      {(route === 'login' || route === 'golden' || route === 'terms') && <Guide key={route} route={route} />}
      {route === 'cheatsheet' && <Cheatsheet sectionId={new URLSearchParams(hash.split('?')[1]).get('section')} />}
      {route === 'changelog' && <Changelog />}
      {route === 'websites' && <Websites />}
      {route === 'instructions' && <Instructions />}
      {route === 'validate' && <ConfigReview />}
      {route === 'multicfg' && <MultiCfgAgg />}
      {route === 'l2evc' && <L2Builder key={hash} />}
      {route === 'l3ip' && <IpBuilder key={hash} />}
      {route === 'sat' && <SatBuilder key={hash} />}
      <footer className="app-footer"><span>Ciena SAOS Node Launchpad - {desktopVersion && <>{desktopVersion} - </>}HTML - v{__APP_VERSION__} - built {__BUILD_DATE__}</span></footer>
    </main>
    <div className={`toast-message ${message ? 'visible' : ''}`} role="status" aria-live="polite">{message}
      {message && <button aria-label="Dismiss notification" onClick={() => setMessage('')}><X size={16} /></button>}</div>
  </div>;
}

function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem('snl-theme') || localStorage.getItem('tbf-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* Fall back to the theme applied before paint. */ }
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

// Decorative page banners for the Retro and Lord of the Rings themes. Original copy; ASCII only.
function ThemeBanner({ skin }: { skin: Skin }) {
  if (skin === 'retro') {
    const visitor = __APP_VERSION__.replace(/\D/g, '').padStart(6, '0');
    return <div className="theme-banner retro-banner" aria-hidden="true">
      <p className="retro-banner-title">~*~ SAOS Node Launchpad 2000 ~*~</p>
      <p className="retro-banner-tagline"><span>Best viewed in Netscape Navigator at 800x600</span><span>*</span>
        <span>Now with 100% more flow points</span><span>*</span><span>You are visitor #{visitor}</span></p>
    </div>;
  }
  return <div className="theme-banner lotr-banner" aria-hidden="true">
    <p className="lotr-banner-title">The Great Ledger of SAOS</p>
    <p className="lotr-banner-subtitle">Wherein every port, flow point and forwarding domain is duly reckoned, and no frame wanders the network unaccounted for</p>
  </div>;
}

const overviewDesigns = [
  { id: 'tasks', title: 'Simple' },
  { id: 'expert', title: 'Expert' },
] as const;
type OverviewDesign = typeof overviewDesigns[number]['id'];
const isOverviewDesign = (v: unknown): v is OverviewDesign => overviewDesigns.some(design => design.id === v);
const migrateOverview = (v: unknown) => v === 'simple' || v === 'learning' ? 'tasks' : v;

function Home() {
  const [design, setDesign] = useStored('overview-design', 'tasks', isOverviewDesign, migrateOverview);
  const visible = [...destinations];
  if (design === 'expert') {
    const priority: Route[] = ['l2evc', 'l3ip', 'sat', 'validate', 'multicfg', 'cheatsheet', 'golden', 'design', 'login', 'terms', 'websites', 'changelog', 'instructions'];
    visible.sort((a, b) => priority.indexOf(a.id) - priority.indexOf(b.id));
  }
  return <div className={`overview overview-${design}`} data-overview={design}>
    <div className="overview-picker"><div className="segments" role="group" aria-label="Overview design">
      {overviewDesigns.map(item => <button key={item.id} aria-pressed={design === item.id} onClick={() => setDesign(item.id)}>{item.title}</button>)}
    </div></div>
    <header className="overview-header"><p className="eyebrow">CIENA SAOS NODE LAUNCHPAD</p>
      <h1>{design === 'expert' ? "Engineer's command desk." : 'Start with the outcome.'}</h1>
    </header>
    {!desktopAvailable() && <Panel title="Download desktop apps" description={`Desktop apps for SNL v${__APP_VERSION__}.`}>
      {import.meta.env.VITE_DESKTOP_DOWNLOADS_READY === 'true'
        ? <p>{[
          ['macOS Apple silicon', `Ciena-SAOS-Node-Launchpad-${__APP_VERSION__}-mac-arm64.dmg`],
          ['Windows x64', `Ciena-SAOS-Node-Launchpad-${__APP_VERSION__}-win-x64-portable.exe`],
          ['Linux x64', `Ciena-SAOS-Node-Launchpad-${__APP_VERSION__}-linux-x64.tar.gz`],
        ].map(([label, name]) => <span key={name}>
          <a href={`${GITHUB_PROJECT}/releases/download/v${__APP_VERSION__}/${name}`}>{label}</a>
          {' ('}<a href={`${GITHUB_PROJECT}/releases/download/v${__APP_VERSION__}/${name}.sha256`}>SHA-256</a>{') '}
        </span>)} <a href={`${GITHUB_PROJECT}/releases/download/v${__APP_VERSION__}/Ciena-SAOS-Node-Launchpad-Install-Instructions.txt`}>Install instructions</a></p>
        : <p>Visit the releases page for available desktop downloads.</p>}
      <p>Unsigned; macOS builds are not notarized. See <a href={`${GITHUB_PROJECT}/releases`} target="_blank" rel="noopener noreferrer">releases and install instructions</a>.</p>
    </Panel>}
    {design === 'tasks' && <div className="overview-missions">
      {[
        { title: 'Bring a node online', text: 'Access and a repeatable baseline.', links: ['login', 'golden', 'terms'] },
        { title: 'Deliver a service', text: 'Ethernet or routed connectivity.', links: ['l2evc', 'l3ip'] },
        { title: 'Prove and troubleshoot', text: 'Benchmark traffic and inspect the CLI.', links: ['sat', 'cheatsheet'] },
      ].map(mission => <Panel key={mission.title} title={mission.title} description={mission.text}>
        {mission.links.map(id => { const item = destinations.find(item => item.id === id)!; return <a className="overview-link" key={id} href={`#/${id}`} data-track={`${mission.title} · ${item.title}`}><item.icon size={18} />{item.title}<ArrowRight size={16} /></a>; })}
      </Panel>)}
    </div>}
    <div className="section-heading"><h2>{design === 'expert' ? 'Direct access' : 'All tools & references'}</h2></div>
    <div className="tool-cards">
      {visible.map(item => design === 'expert'
        ? <a className="overview-link overview-directory-item" key={item.id} href={`#/${item.id}`} data-track={`Card · ${item.title}`}><item.icon size={18} /><div><strong>{item.title}</strong>
          <p>{item.description}</p></div><ArrowRight size={14} /></a>
        : <ToolCard key={item.id} item={item} />)}
    </div>
  </div>;
}
function ToolCard({ item }: { item: Destination }) {
  return <a href={`#/${item.id}`} className="tool-card" data-track={`Card · ${item.title}`}><span className="tool-icon"><item.icon size={20} /></span>
    <h3>{item.title}</h3><p>{item.description}</p><div className="tool-card-footer"><span>{item.group}</span><ArrowRight size={15} /></div></a>;
}
