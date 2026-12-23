import { NETCONF_NS, x } from '@node-net/netconf/core';
import { z } from 'zod';

const FD_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd';
const FP_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp';
const CLASSIFIER_NS = 'urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier';
const CFM_NS = 'http://metroethernetforum.org/ns/yang/mef-cfm';
const protectedNames = new Set(['remote', 'remote-fd', 'mgmtbr0', 'default-vid-127']);
const name = z.string().regex(/^[A-Za-z0-9_.-]{1,110}$/);
const fpName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const port = z.string().regex(/^[A-Za-z0-9_.:/-]{1,110}$/);
const domain = z.string().regex(/^[A-Za-z0-9_.:-]{1,43}$/);
const association = z.string().regex(/^[A-Za-z0-9_.:-]{1,45}$/);
const schema = z.strictObject({
  model: z.enum(['3984', '3926']),
  fd: name,
  endpoints: z.tuple([
    z.strictObject({ port, fp: fpName }),
    z.strictObject({ port, fp: fpName }),
  ]),
  classifiers: z.array(fpName).max(4097).optional(),
  association: z.strictObject({ domain, name: association }).optional(),
});

export function parseEvcRemoval(input: unknown) {
  const intent = schema.parse(input);
  const values = [intent.fd, ...intent.endpoints.flatMap(endpoint => [endpoint.port, endpoint.fp]), ...(intent.classifiers ?? [])];
  if (intent.association) values.push(intent.association.domain, intent.association.name);
  if (values.some(value => protectedNames.has(value.toLowerCase()))
    || new Set(intent.classifiers ?? []).size !== (intent.classifiers?.length ?? 0)
    || intent.endpoints[0].port.toLowerCase() === intent.endpoints[1].port.toLowerCase()
    || intent.endpoints.some(endpoint => endpoint.fp !== `fp${endpoint.port.replace(/\//g, '_')}_${intent.fd}`)) {
    throw new Error('Invalid or protected EVC removal identity');
  }
  return intent;
}

export function buildEvcRemovalConfigs(input: unknown) {
  const intent = parseEvcRemoval(input);
  const del = { operation: { ns: NETCONF_NS, prefix: 'nc', value: 'delete' } };
  const configs = [
    ...(intent.association ? [x('maintenance-domain', { xmlns: CFM_NS },
      x('id', intent.association.domain),
      x('maintenance-association', del, x('id', intent.association.name)))] : []),
    ...[...intent.endpoints].reverse().map(endpoint =>
      x('fps', { xmlns: FP_NS }, x('fp', del, x('name', endpoint.fp)))),
    x('fds', { xmlns: FD_NS }, x('fd', del, x('name', intent.fd))),
    ...(intent.classifiers ?? []).map(classifier =>
      x('classifiers', { xmlns: CLASSIFIER_NS }, x('classifier', del, x('name', classifier)))),
  ];
  return { intent, configs: configs.map(config => x('config', { xmlns: NETCONF_NS }, config).toString()) };
}
