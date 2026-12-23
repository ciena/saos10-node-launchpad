import { ExternalLink } from 'lucide-react';
import myCiena from '../assets/websites/my-ciena.webp?inline';
import snl from '../assets/websites/snl.webp?inline';
import validator from '../assets/websites/saos-validator.webp?inline';
import labs from '../assets/websites/saos-labs.webp?inline';
import ansible from '../assets/websites/ansible-saos10.webp?inline';
import { websites } from '../websites';
import { PageHead } from './components';
import { notify } from './state';

const images: Record<string, string> = {
  'my-ciena': myCiena, snl, 'saos-validator': validator, 'saos-labs': labs,
  ansible,
};

function openDesktopLink(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  if (!window.snliDesktop) return;
  event.preventDefault();
  void window.snliDesktop.openWebsite(href).catch(error => notify(`Unable to open website: ${String(error)}`));
}

export function Websites() {
  return <>
    <PageHead eyebrow="WEBSITES" title="Websites" description="Ciena support and the public SAOS projects on github.com/ciena. Links open in a new tab." />
    <div className="website-grid" data-testid="websites">
      {websites.map(site => <article key={site.id} className="website-card">
        {images[site.id] && <a href={site.href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true"
          onClick={event => openDesktopLink(event, site.href)}>
          <img src={images[site.id]} alt="" loading="lazy" width={640} height={310} />
        </a>}
        <div className="website-body">
          <span className="badge">{site.tag}</span>
          <h2><a href={site.href} target="_blank" rel="noopener noreferrer" onClick={event => openDesktopLink(event, site.href)}>
            {site.title} <ExternalLink size={14} aria-hidden="true" />
          </a></h2>
          <p className="website-url">{site.href.replace(/^https:\/\//, '').replace(/\/$/, '')}</p>
          {'shotCaption' in site && <p className="website-caption">{site.shotCaption}</p>}
          <p>{site.description}</p>
          {'links' in site && site.links && <div className="website-links">{site.links.map(link =>
            <a key={link.href} className="button button-small" href={link.href} target="_blank" rel="noopener noreferrer"
              onClick={event => openDesktopLink(event, link.href)}>{link.label} <ExternalLink size={12} aria-hidden="true" /></a>
          )}</div>}
        </div>
      </article>)}
    </div>
  </>;
}
