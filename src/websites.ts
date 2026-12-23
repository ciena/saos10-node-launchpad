// Public support and SAOS project links.
export const websites = [
  {
    id: 'my-ciena', title: 'Ciena Support Portal (myCiena)', tag: 'Support',
    description: 'Product documentation, software downloads, release notes, licenses and technical support cases. Sign-in with a Ciena or customer account is required.',
    href: 'https://my.ciena.com',
  },
  {
    id: 'snl', title: 'SAOS 10 Node Launchpad (SNL)', tag: 'Config builder',
    description: 'Browser-based builder for SAOS 10 configuration: pick a platform and a service, fill in the guided fields, and copy the generated CLI. Includes SAOS 10 how-to guides.',
    href: 'https://ciena.github.io/saos10-node-launchpad/',
    links: [{ label: 'GitHub repo', href: 'https://github.com/ciena/saos10-node-launchpad' }],
  },
  {
    id: 'saos-validator', title: 'SAOS Validator', tag: 'Config validation',
    shotCaption: 'Sample: a three-line EVC (classifier, forwarding domain, flow point) validated and converted To XML for SAOS 10.12.00-0228 on cn5164.',
    description: 'Checks SAOS 10 CLI against the YANG models of a chosen release and platform (leafrefs, must/when rules, types, mandatory leaves), and converts CLI to NETCONF XML and back. Runs in the browser; no sign-in.',
    href: 'https://dgwl7tykn828q.cloudfront.net/',
  },
  {
    id: 'saos-labs', title: 'SAOS Labs', tag: 'Hands-on labs',
    description: 'Self-paced containerlab labs for SAOS 10: foundations (F0–F5) and services (S1–S3) with topologies, step-by-step tasks and verification.',
    href: 'https://ciena.github.io/saos-labs/',
    links: [{ label: 'GitHub repo', href: 'https://github.com/ciena/saos-labs' }],
  },
  {
    id: 'network-facts', title: 'SAOS Network Facts', tag: 'Config analysis',
    description: 'Extracts per-device facts (interfaces, IS-IS, OSPF, BGP, EVPN, CFM and more) from SAOS 6, 8 and 10 configurations into one vendor-neutral JSON schema.',
    href: 'https://ciena.github.io/saos-network-facts/',
    links: [{ label: 'GitHub repo', href: 'https://github.com/ciena/saos-network-facts' }],
  },
  {
    id: 'ansible', title: 'Ansible collection ciena.saos10', tag: 'Automation',
    description: 'Ansible modules and playbooks for SAOS 10 over NETCONF. Sibling collections exist for SAOS 8 (ciena.saos8) and SAOS 6 (ciena.saos6).',
    href: 'https://github.com/ciena/ciena.saos10',
    links: [
      { label: 'ciena.saos8', href: 'https://github.com/ciena/ciena.saos8' },
      { label: 'ciena.saos6', href: 'https://github.com/ciena/ciena.saos6' },
    ],
  },
] satisfies { id: string; title: string; tag: string; description: string; href: string; shotCaption?: string; links?: { label: string; href: string }[] }[];

export const websiteUrls = new Set(websites.flatMap(site => [
  site.href, ...('links' in site ? (site.links ?? []).map(link => link.href) : []),
]));
