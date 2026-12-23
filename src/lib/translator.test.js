import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { configText, DEVICE_392X, generate } from '../generator/l2evc.js';
import { buildEvcIntent } from '../ui/EvcCandidate.ts';
import { buildEvcCreateDraft } from '../generator/evc-create-draft.ts';
import { DEFAULT_TRANSLATOR_URL, previewSaosXml, validateSaosCli } from './translator.js';

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'x-app-version': '4.2.0' },
  });
}

function inspectEvcXml(xml) {
  const script = `
import json
import sys
import xml.etree.ElementTree as ET

root = ET.fromstring(sys.stdin.read())
ns = {
    "nc": "urn:ietf:params:xml:ns:netconf:base:1.0",
    "c": "urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier",
    "d": "urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fd",
    "f": "urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp",
}
assert root.tag == "{%s}config" % ns["nc"]
assert len(root) == 3
assert {e.tag for e in root} == {"{%s}classifiers" % ns["c"], "{%s}fds" % ns["d"], "{%s}fps" % ns["f"]}
assert not any(e.attrib for e in root.iter())
def value(element, path):
    return element.findtext(path, namespaces=ns)
def transform(fp, direction):
    node = fp.find("f:" + direction + "-l2-transform", ns)
    if node is None:
        return None
    assert len(node.findall("f:vlan-stack", ns)) == 1
    stack = node.find("f:vlan-stack", ns)
    assert stack is not None
    pop = stack.find("f:pop-type", ns)
    assert pop is None or (not list(pop) and not (pop.text or "").strip())
    return {"name": value(node, "f:" + direction + "-name"),
            "tag": value(stack, "f:tag"), "pop": pop is not None,
            "tpid": value(stack, "f:push-tpid"), "vid": value(stack, "f:push-vid")}
domains = root.findall("d:fds/d:fd", ns)
assert len(domains) == 1
classifiers = root.findall("c:classifiers/c:classifier", ns)
fps = root.findall("f:fps/f:fp", ns)
print(json.dumps({
    "fd": {"name": value(domains[0], "d:name"), "mode": value(domains[0], "d:mode"),
           "vlan": value(domains[0], "d:vlan-id")},
    "classifiers": [{"name": value(c, "c:name"),
                     "parameter": value(c, "c:filter-entry/c:filter-parameter"),
                     "tag": value(c, "c:filter-entry/c:vtags/c:tag"),
                     "vlan": value(c, "c:filter-entry/c:vtags/c:vlan-id")} for c in classifiers],
    "fps": [{"name": value(fp, "f:name"), "fd": value(fp, "f:fd-name"),
             "port": value(fp, "f:logical-port"),
             "classifiers": [e.text for e in fp.findall("f:classifier-list", ns)],
             "ingress": transform(fp, "ingress"), "egress": transform(fp, "egress")} for fp in fps],
}))
`;
  return JSON.parse(execFileSync('python3', ['-c', script], { input: xml, encoding: 'utf8' }));
}

test('independent libyang checks synthetic EVC data against base schemas',
  { skip: !process.env.SNL_TEST_YANGLINT || !process.env.SNL_TEST_YANG_PATH ||
      !process.env.SNL_TEST_TRANSLATOR_PYTHON || !process.env.SNL_TEST_TRANSLATOR_REPO, timeout: 120000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'snl-yang-'));
    const yang = process.env.SNL_TEST_YANG_PATH;
    const tool = process.env.SNL_TEST_YANGLINT;
    const schemas = ['ciena-mef-classifier.yang', 'ciena-mef-fd.yang', 'ciena-mef-fp.yang', 'ciena-mef-logical-port.yang']
      .map(name => join(yang, name));
    const convert = `
import json, sys
from lxml import etree
from api import cli_to_xml
result = etree.fromstring(cli_to_xml(sys.stdin.read(), "10_12_00_0228").encode())
print(json.dumps("".join(etree.tostring(child, encoding="unicode") for child in result)))
`;
    const compareDraft = `
import json, sys
from lxml import etree
from api import cli_to_xml
data = json.load(sys.stdin)
draft = etree.fromstring(data["draft"].encode())
converted = etree.fromstring(cli_to_xml(data["cli"], "10_12_00_0228").encode())
nc = "{urn:ietf:params:xml:ns:netconf:base:1.0}operation"
items = [item for root in draft for item in root]
assert len(items) == data["item_count"]
assert all(item.get(nc) == "create" and len(item.attrib) == 1 for item in items)
def normalized(element):
    attrs = tuple(sorted((k, v) for k, v in element.attrib.items() if k != nc))
    children = sorted((normalized(child) for child in element), key=repr)
    return (element.tag, (element.text or "").strip(), attrs, children)
assert normalized(draft) == normalized(converted), "Create draft differs from generated CLI conversion"
print(json.dumps("".join(etree.tostring(child, encoding="unicode") for child in draft)))
`;
    const prior = '<logical-ports xmlns="urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-logical-port">' +
      '<logical-port><name>1</name></logical-port><logical-port><name>2</name></logical-port></logical-ports>';
    const validate = (mode, file) => execFileSync(tool, ['-t', mode, ...(mode === 'config' ? ['-e'] : []),
      '-p', yang, ...schemas, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      for (const [name, input] of [
        ['3984', { serviceName: 'probeA', left: { role: 'UNI', vlan: '101', port: '1' },
          right: { role: 'ENNI', vlan: '200', port: '2' }, cfm: { enabled: false } }],
        ['3926', { serviceName: 'probeB', device: DEVICE_392X, fdSvlan: '83',
          left: { vlan: '101', port: '1' }, right: { vlan: '101', port: '2' }, cfm: { enabled: false } }],
      ]) {
        const out = generate(input);
        assert.deepEqual(out.warnings.filter(item => item.level === 'error'), []);
        const fragments = JSON.parse(execFileSync(process.env.SNL_TEST_TRANSLATOR_PYTHON, ['-c', convert], {
          cwd: process.env.SNL_TEST_TRANSLATOR_REPO, input: configText(out), encoding: 'utf8',
        }));
        const file = join(dir, `${name}.xml`);
        writeFileSync(file, fragments);
        assert.throws(() => validate('config', file), error => /Invalid leafref/.test(error.stderr),
          'Missing assumed logical ports must fail datastore validation');
        writeFileSync(file, fragments + prior);
        validate('config', file);
        assert.match(fragments, /<pop-type\s*\/>/);
        writeFileSync(file, fragments.replace(/<pop-type\s*\/>/, '<pop-type>None</pop-type>'));
        assert.throws(() => validate('edit', file), error => /Invalid empty value/.test(error.stderr),
          'A populated YANG empty leaf must fail edit validation');
        const intent = buildEvcIntent(out);
        assert.ok(intent, `${name}: supported UI intent unavailable`);
        const preview = buildEvcCreateDraft(intent);
        const draftFragments = JSON.parse(execFileSync(process.env.SNL_TEST_TRANSLATOR_PYTHON, ['-c', compareDraft], {
          cwd: process.env.SNL_TEST_TRANSLATOR_REPO,
          input: JSON.stringify({ draft: preview.xml, cli: configText(out), item_count: intent.classifiers.length + 3 }),
          encoding: 'utf8',
        }));
        writeFileSync(file, draftFragments);
        execFileSync(tool, ['-t', 'edit', '-p', yang, join(yang, 'ietf-netconf.yang'), ...schemas, file],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        writeFileSync(file, draftFragments.replace('nc:operation="create"', 'nc:operation="invalid"'));
        assert.throws(() => execFileSync(tool, ['-t', 'edit', '-p', yang, join(yang, 'ietf-netconf.yang'), ...schemas, file],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), /Command failed/,
        'An invalid operation must fail independent edit validation');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('characterizes classifier-reference modification output without treating it as safe to apply',
  { skip: !process.env.SNL_TEST_YANGLINT || !process.env.SNL_TEST_YANG_PATH ||
      !process.env.SNL_TEST_TRANSLATOR_PYTHON || !process.env.SNL_TEST_TRANSLATOR_REPO, timeout: 120000 }, () => {
    const convert = `
import json, sys
from lxml import etree
from api import cli_to_xml
xml = cli_to_xml(sys.stdin.read(), "10_12_00_0228", require_pivot_parity=True)
root = etree.fromstring(xml.encode())
print(json.dumps({"xml": xml, "fragments": "".join(etree.tostring(child, encoding="unicode") for child in root)}))
`;
    const inspect = `
import json, sys
import xml.etree.ElementTree as ET
nc = "urn:ietf:params:xml:ns:netconf:base:1.0"
c = "urn:ciena:params:xml:ns:yang:ciena-pn::ciena-mef-classifier"
f = "urn:ciena:params:xml:ns:yang:ciena-pn:ciena-mef-fp"
root = ET.fromstring(sys.stdin.read())
assert root.tag == "{%s}config" % nc
assert len(root) == 2
classifiers = root.find("{%s}classifiers" % c)
fps = root.find("{%s}fps" % f)
assert classifiers is not None and fps is not None
def op(node):
    return node.get("{%s}operation" % nc)
print(json.dumps({
    "classifier_container_op": op(classifiers),
    "classifiers": [{"name": item.findtext("{%s}name" % c), "op": op(item),
                     "tag": item.findtext(".//{%s}tag" % c),
                     "vlan": item.findtext(".//{%s}vlan-id" % c)} for item in classifiers],
    "fp_container_op": op(fps),
    "fps": [{"name": fp.findtext("{%s}name" % f), "op": op(fp),
             "references": [{"name": ref.text, "op": op(ref)}
                            for ref in fp.findall("{%s}classifier-list" % f)]} for fp in fps],
}))
`;
    const yang = process.env.SNL_TEST_YANG_PATH;
    const schemas = ['ietf-netconf.yang', 'ciena-mef-classifier.yang', 'ciena-mef-fp.yang']
      .map(name => join(yang, name));
    const dir = mkdtempSync(join(tmpdir(), 'snl-modify-yang-'));
    try {
      for (const [label, names] of [
        ['3984', ['fp1_probeA']],
        ['3926', ['fp1_probeB', 'fp2_probeB']],
      ]) {
        const cli = [
          'classifiers classifier CLASSIFIER_102 filter-entry vtag-stack vtags 1 vlan-id 102',
          ...names.flatMap(name => [
            `no fps fp ${name} classifier-list CLASSIFIER_101`,
            `fps fp ${name} classifier-list CLASSIFIER_102`,
          ]),
        ].join('\n');
        const output = JSON.parse(execFileSync(process.env.SNL_TEST_TRANSLATOR_PYTHON, ['-c', convert], {
          cwd: process.env.SNL_TEST_TRANSLATOR_REPO, input: cli, encoding: 'utf8',
        }));
        const result = JSON.parse(execFileSync('python3', ['-c', inspect], { input: output.xml, encoding: 'utf8' }));
        assert.equal(result.classifier_container_op, 'merge');
        assert.deepEqual(result.classifiers, [{ name: 'CLASSIFIER_102', op: null, tag: '1', vlan: '102' }]);
        assert.equal(result.fp_container_op, 'merge');
        assert.deepEqual(result.fps, names.map(name => ({
          name, op: null, references: [
            { name: 'CLASSIFIER_102', op: null },
            { name: 'CLASSIFIER_101', op: 'remove' },
          ],
        })));
        const file = join(dir, `${label}.xml`);
        writeFileSync(file, output.fragments);
        execFileSync(process.env.SNL_TEST_YANGLINT, ['-t', 'edit', '-p', yang, ...schemas, file],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('translator validates through its MCP handshake and preserves the target context', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    const body = JSON.parse(options.body);
    if (body.method === 'initialize') return response({ result: { protocolVersion: '2025-06-18' } });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    return response({ result: { content: [{ type: 'text', text: JSON.stringify({ result: {
      valid: true, message: 'Configuration is valid.', details: [],
    } }) }] } });
  };

  const result = await validateSaosCli({
    cli: 'config\nsystem config hostname edge-1\nexit',
    saosVersion: '10_12_00_0228',
    platform: 'cn3984',
    fetchImpl,
  });

  assert.equal(result.valid, true);
  assert.equal(result.validatorVersion, '4.2.0');
  assert.deepEqual(requests.map(request => request.body.method), [
    'initialize', 'notifications/initialized', 'tools/call',
  ]);
  assert.equal(requests[2].url, DEFAULT_TRANSLATOR_URL);
  assert.deepEqual(requests[2].body.params, {
    name: 'validate_cli',
    arguments: {
      saos_version: '10_12_00_0228',
      platform: 'cn3984',
      cli: 'config\nsystem config hostname edge-1\nexit',
    },
  });
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.headers['mcp-protocol-version'], '2025-06-18');
});

test('translator surfaces transport failures instead of returning a validation verdict', async () => {
  await assert.rejects(validateSaosCli({
    cli: 'config',
    saosVersion: '10_12_00_0228',
    platform: 'cn5164',
    fetchImpl: async () => response({ error: 'unavailable' }, 503),
  }), /HTTP 503/);
});

test('translator uses MCP server version when the app-version header is not exposed', async () => {
  const fetchImpl = async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = request.method === 'initialize'
      ? { serverInfo: { version: '4.3.0' } }
      : { structuredContent: { result: { valid: true } } };
    return new Response(JSON.stringify({ result }), { headers: { 'content-type': 'application/json' } });
  };
  const verdict = await validateSaosCli({
    cli: 'config', saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl,
  });
  assert.equal(verdict.validatorVersion, '4.3.0');
});

test('translator sends optional prior CLI and requires its separate verdict', async () => {
  const calls = [];
  let priorResult = [{ index: 0, errors: 2 }];
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.method === 'initialize') return response({ result: {} });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    return response({ result: { structuredContent: { result: { valid: true, details: [], prior: priorResult } } } });
  };
  const options = { cli: 'fds fd demo mode vpls', priorCli: 'maintenance-domain md3\n',
    saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl };
  const verdict = await validateSaosCli(options);
  assert.deepEqual(calls[2].params.arguments.prior, [{ format: 'cli', text: options.priorCli }]);
  assert.equal(verdict.prior[0].errors, 2);
  for (const invalid of [undefined, [], [{ index: 0, errors: -1 }], [{ index: 1, errors: 0 }]]) {
    priorResult = invalid;
    await assert.rejects(validateSaosCli(options), /prior-configuration verdict/);
  }
});

test('translator rejects invalid target fields before making a network request', async () => {
  let called = false;
  await assert.rejects(validateSaosCli({
    cli: 'config',
    saosVersion: '10.12',
    platform: 'cn5164',
    fetchImpl: async () => { called = true; return response({}); },
  }), /SAOS release must use the format/);
  assert.equal(called, false);
});

test('browser network errors explain CORS and the Translator app alternative', async () => {
  await assert.rejects(validateSaosCli({
    cli: 'config',
    saosVersion: '10_12_00_0228',
    platform: 'cn3984',
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  }), /Cannot reach.*internet access.*CORS.*https:\/\/dgwl7tykn828q\.cloudfront\.net\/.*not been validated/);
  const controller = new AbortController();
  controller.abort();
  const aborted = new DOMException('Request aborted', 'AbortError');
  await assert.rejects(validateSaosCli({
    cli: 'config', saosVersion: '10_12_00_0228', platform: 'cn3984', signal: controller.signal,
    fetchImpl: async () => { throw aborted; },
  }), error => error === aborted);
});

test('XML preview discovers parity support before sending CLI and preserves conversion validation', async () => {
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method === 'tools/list') return response({ result: { tools: [{
      name: 'convert_cli', inputSchema: { properties: { require_pivot_parity: { type: 'boolean' } } },
    }] } });
    if (body.method === 'tools/call') return response({ result: { structuredContent: {
      ok: true, data: '<config/>', validation: { valid: false, details: [{ severity: 'error', message: 'missing prior' }] },
    } } });
    return response({ result: {} });
  };
  const result = await previewSaosXml({
    cli: 'fds fd demo mode vpls', saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl,
  });
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.deepEqual(calls[3].params, { name: 'convert_cli', arguments: {
    saos_version: '10_12_00_0228', platform: 'cn3984', cli: 'fds fd demo mode vpls',
    convert_to: 'xml', require_pivot_parity: true,
  } });
  assert.equal(result.xml, '<config/>');
  assert.equal(result.validation.valid, false);
  assert.equal(result.validation.details[0].message, 'missing prior');
  assert.equal(result.validatorVersion, '4.2.0');
});

test('XML preview refuses unsupported capability without sending configuration', async () => {
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    return response({ result: body.method === 'tools/list'
      ? { tools: [{ name: 'convert_cli', inputSchema: { properties: {} } }] } : {} });
  };
  await assert.rejects(previewSaosXml({
    cli: 'private cli', saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl,
  }), /does not advertise.*No configuration was sent/);
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.ok(calls.every(call => !JSON.stringify(call).includes('private cli')));
});

test('XML preview rejects conversion failures and malformed responses', async () => {
  let payload;
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method === 'tools/list') return response({ result: { tools: [{
      name: 'convert_cli', inputSchema: { properties: { require_pivot_parity: { type: 'boolean' } } },
    }] } });
    if (body.method === 'tools/call') return response({ result: { structuredContent: payload } });
    return response({ result: {} });
  };
  const options = { cli: 'fds fd demo mode vpls', saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl };
  payload = { ok: false, data: '<unsafe/>', validation: { valid: false, message: 'pivot mismatch' } };
  await assert.rejects(previewSaosXml(options), /XML conversion failed: pivot mismatch/);
  for (const invalid of [
    { ok: true, data: '<config/>' }, { ok: true, data: '', validation: { valid: true } },
    { ok: true, data: '<config/>', validation: { valid: true, details: [{ message: {} }] } },
  ]) {
    payload = invalid;
    await assert.rejects(previewSaosXml(options), /invalid conversion response|did not return XML/);
  }
});

test('stateful translator sessions close on success and failures', async () => {
  for (const action of ['validate', 'preview', 'unsupported', 'initialize-error']) {
    const calls = [];
    const fetchImpl = async (_url, options) => {
      calls.push(options);
      if (options.method === 'DELETE') return new Response(null, { status: 200 });
      const { method } = JSON.parse(options.body);
      if (method === 'initialize') {
        return new Response(action === 'initialize-error' ? 'not-json' : JSON.stringify({ result: {} }), {
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'test-session' },
        });
      }
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (method === 'tools/list') return response({ result: { tools: action === 'unsupported' ? [] : [{
        name: 'convert_cli', inputSchema: { properties: { require_pivot_parity: { type: 'boolean' } } },
      }] } });
      return response({ result: { structuredContent: action === 'validate'
        ? { result: { valid: true } }
        : { ok: true, data: '<config/>', validation: { valid: true } } } });
    };
    const options = { cli: 'config', saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl };
    if (action === 'validate') assert.equal((await validateSaosCli(options)).valid, true);
    else if (action === 'preview') assert.equal((await previewSaosXml(options)).xml, '<config/>');
    else await assert.rejects(previewSaosXml(options));
    const close = calls.at(-1);
    assert.equal(close.method, 'DELETE');
    assert.equal(close.headers['mcp-session-id'], 'test-session');
    assert.equal(close.headers['mcp-protocol-version'], '2025-06-18');
    assert.equal(close.credentials, 'omit');
    assert.equal(close.body, undefined);
  }
});

test('session cleanup uncertainty is surfaced on results, failure, and cancellation', async () => {
  for (const closeStatus of [405, 500, 'network']) {
    for (const operation of ['success', 'failure', 'cancel']) {
      const controller = new AbortController();
      let cleanupSignal;
      const fetchImpl = async (_url, options) => {
        if (options.method === 'DELETE') {
          cleanupSignal = options.signal;
          if (closeStatus === 'network') throw new TypeError('network failure');
          return new Response(null, { status: closeStatus });
        }
        const { method } = JSON.parse(options.body);
        if (method === 'initialize') return new Response(JSON.stringify({ result: {} }), {
          headers: { 'mcp-session-id': 'test-session' },
        });
        if (method === 'notifications/initialized') {
          if (operation === 'cancel') {
            controller.abort();
            throw new DOMException('Request aborted', 'AbortError');
          }
          return new Response(null, { status: 202 });
        }
        if (operation === 'failure') return response({}, 503);
        return response({ result: { structuredContent: { result: { valid: true } } } });
      };
      const options = { cli: 'config', saosVersion: '10_12_00_0228', platform: 'cn3984',
        signal: controller.signal, fetchImpl };
      if (operation === 'success') {
        const result = await validateSaosCli(options);
        assert.equal(result.valid, true);
        assert.match(result.sessionWarning, /session (termination|lifetime)/i);
      } else {
        await assert.rejects(validateSaosCli(options), error => {
          assert.equal(error.name, 'TranslatorSessionCleanupError');
          assert.match(error.message, operation === 'failure' ? /HTTP 503/ : /aborted/);
          assert.match(error.message, /session (termination|lifetime)/i);
          return true;
        });
      }
      assert.ok(cleanupSignal && cleanupSignal !== controller.signal);
      assert.equal(cleanupSignal.aborted, false);
    }
  }
});

test('cancellation during session cleanup does not return a stale verdict', async () => {
  const controller = new AbortController();
  const fetchImpl = async (_url, options) => {
    if (options.method === 'DELETE') {
      controller.abort();
      assert.equal(options.signal.aborted, false);
      return new Response(null, { status: 200 });
    }
    const { method } = JSON.parse(options.body);
    if (method === 'initialize') return new Response(JSON.stringify({ result: {} }), {
      headers: { 'mcp-session-id': 'test-session' },
    });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    return response({ result: { structuredContent: { result: { valid: true } } } });
  };
  await assert.rejects(validateSaosCli({
    cli: 'config', saosVersion: '10_12_00_0228', platform: 'cn3984',
    signal: controller.signal, fetchImpl,
  }), error => error.name === 'AbortError');
});

test('XML preview client uses real local MCP HTTP transports',
    { skip: !process.env.SNL_TEST_TRANSLATOR_PYTHON || !process.env.SNL_TEST_TRANSLATOR_REPO, timeout: 180000 },
    async () => {
      const script = `
import socket
import sys
import uvicorn
from mcp_server import create_server

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
sock.listen(128)
print(sock.getsockname()[1], flush=True)
stateless = sys.argv[1] == "stateless"
app = create_server().http_app(path="/mcp", stateless_http=stateless, json_response=stateless)
uvicorn.Server(uvicorn.Config(app, log_level="error")).run(sockets=[sock])
`;
      for (const mode of ['stateful', 'stateless']) {
        const child = spawn(process.env.SNL_TEST_TRANSLATOR_PYTHON, ['-c', script, mode], {
          cwd: process.env.SNL_TEST_TRANSLATOR_REPO, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-8000); });
        const exited = new Promise(resolve => {
          child.once('error', error => resolve({ error: error.message }));
          child.once('exit', (code, signal) => resolve({ code, signal }));
        });
        try {
          const port = await Promise.race([
            new Promise(resolve => child.stdout.once('data', data => resolve(Number(String(data).trim())))),
            exited.then(result => { throw new Error(`Local translator exited: ${JSON.stringify(result)} ${stderr}`); }),
            delay(15000, undefined, { ref: false }).then(() => { throw new Error(`Local translator startup timed out: ${stderr}`); }),
          ]);
          assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
          const url = `http://127.0.0.1:${port}/mcp`;
          let ready = false;
          for (let i = 0; i < 100; i++) {
            try {
              const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
              ready = response.status === 405 || response.status === 400 || response.status === 406;
              if (ready) break;
              throw new Error(`Unexpected readiness response: HTTP ${response.status}`);
            } catch (error) {
              if (!(error instanceof TypeError)) throw error;
              if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Local translator exited: ${stderr}`);
              await delay(50);
            }
          }
          assert.ok(ready, `Local translator was not ready: ${stderr}`);
          const calls = [];
          const fetchImpl = async (originalUrl, options) => {
            assert.equal(originalUrl, DEFAULT_TRANSLATOR_URL);
            const result = await fetch(url, options);
            calls.push({ method: options.method, body: options.body ? JSON.parse(options.body) : undefined,
              session: options.headers['mcp-session-id'], status: result.status });
            return result;
          };
          const output = generate({ left: { role: 'ENNI' }, cfm: { enabled: false } });
          const preview = await previewSaosXml({
            cli: configText(output), saosVersion: '10_12_00_0228', platform: 'cn3984', fetchImpl,
          });
          assert.equal(preview.validation.valid, true);
          assert.match(preview.xml, /<pop-type\s*\/>/);
          assert.doesNotMatch(preview.xml, /<pop-type>None<\/pop-type>/);
          assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.body.method),
            ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
          assert.equal(calls[3].body.params.arguments.require_pivot_parity, true);
          if (mode === 'stateful') {
            assert.ok(calls[1].session);
            assert.ok(calls.slice(1).every(call => call.session === calls[1].session));
            assert.equal(calls.at(-1).method, 'DELETE');
            assert.ok(calls.at(-1).status >= 200 && calls.at(-1).status < 300);
            const reuse = await fetch(url, { method: 'POST', headers: {
              'content-type': 'application/json', accept: 'application/json, text/event-stream',
              'mcp-session-id': calls[1].session, 'mcp-protocol-version': '2025-06-18',
            }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
            assert.equal(reuse.status, 404);
          } else {
            assert.ok(calls.every(call => !call.session));
            assert.ok(calls.every(call => call.method === 'POST'));
          }
          await assert.rejects(previewSaosXml({
            cli: 'classifiers classifier CA filter-operation match-any\n'
              + 'no classifiers classifier CA filter-entry vtag-stack logical-not\n',
            saosVersion: '10_12_00_0228', platform: 'cn5164', fetchImpl,
          }), /XML conversion failed:.*pivot mismatch/);
          if (mode === 'stateful') assert.equal(calls.at(-1).method, 'DELETE');
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
          let result = await Promise.race([exited, delay(5000, undefined, { ref: false }).then(() => null)]);
          if (!result) {
            child.kill('SIGKILL');
            result = await Promise.race([exited, delay(5000, undefined, { ref: false }).then(() => null)]);
          }
          assert.ok(result, `Could not stop local translator process ${child.pid}`);
        }
      }
    });

test('XML preview client uses the real local MCP translator for synthetic EVCs',
  { skip: !process.env.SNL_TEST_TRANSLATOR_PYTHON || !process.env.SNL_TEST_TRANSLATOR_REPO, timeout: 120000 },
  async () => {
    const client = new Client({ name: 'snl-preview-integration-test', version: '0.0.0' });
    const transport = new StdioClientTransport({
      command: process.env.SNL_TEST_TRANSLATOR_PYTHON,
      args: ['mcp_server.py'],
      cwd: process.env.SNL_TEST_TRANSLATOR_REPO,
    });
    const calls = [];
    try {
      await client.connect(transport);
      const fetchImpl = async (_url, options) => {
        const request = JSON.parse(options.body);
        calls.push(request);
        if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
        let result;
        if (request.method === 'initialize') result = { protocolVersion: '2025-06-18' };
        else if (request.method === 'tools/list') result = await client.listTools();
        else if (request.method === 'tools/call') result = await client.callTool(request.params);
        else throw new Error(`Unexpected preview request: ${request.method}`);
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), {
          headers: { 'content-type': 'application/json' },
        });
      };
      const pop = { name: 'egressPop', tag: '1', pop: true, tpid: null, vid: null };
      const push83 = { name: 'ingressPush83', tag: '1', pop: false, tpid: 'tpid-8100', vid: '83' };
      for (const [platform, input, popCount, expected] of [
        ['cn3984', { serviceName: 'probeA', left: { role: 'UNI', vlan: '101', port: '1' },
          right: { role: 'ENNI', vlan: '200', port: '2' }, cfm: { enabled: false } }, 1, {
          fd: { name: 'probeA', mode: 'vpls', vlan: null },
          classifiers: [
            { name: 'CLASSIFIER_101', parameter: 'vtag-stack', tag: '1', vlan: '101' },
            { name: 'CLASSIFIER_200', parameter: 'vtag-stack', tag: '1', vlan: '200' },
          ],
          fps: [
            { name: 'fp1_probeA', fd: 'probeA', port: '1', classifiers: ['CLASSIFIER_101'], ingress: null, egress: null },
            { name: 'fp2_probeA', fd: 'probeA', port: '2', classifiers: ['CLASSIFIER_200'],
              ingress: { name: 'ingressPop', tag: '1', pop: true, tpid: null, vid: null },
              egress: { name: 'egressPush200', tag: '1', pop: false, tpid: 'tpid-8100', vid: '200' } },
          ],
        }],
        ['cn3926', { serviceName: 'probeB', device: DEVICE_392X, fdSvlan: '83',
          left: { vlan: '101', port: '1' }, right: { vlan: '101', port: '2' }, cfm: { enabled: false } }, 2, {
          fd: { name: 'probeB', mode: 'vpls', vlan: '83' },
          classifiers: [
            { name: 'CLASSIFIER_101', parameter: 'vtag-stack', tag: '1', vlan: '101' },
          ],
          fps: [
            { name: 'fp1_probeB', fd: 'probeB', port: '1', classifiers: ['CLASSIFIER_101'], ingress: push83, egress: pop },
            { name: 'fp2_probeB', fd: 'probeB', port: '2', classifiers: ['CLASSIFIER_101'], ingress: push83, egress: pop },
          ],
        }],
      ]) {
        const output = generate(input);
        assert.deepEqual(output.warnings.filter(item => item.level === 'error'), []);
        const preview = await previewSaosXml({
          cli: configText(output), saosVersion: '10_12_00_0228', platform, fetchImpl,
        });
        assert.equal(preview.validation.valid, true);
        assert.equal((preview.xml.match(/<pop-type\s*\/>/g) || []).length, popCount);
        assert.doesNotMatch(preview.xml, /<pop-type>None<\/pop-type>/);
        assert.deepEqual(inspectEvcXml(preview.xml), expected);
      }
      const cfm = generate();
      const cfmPreview = await previewSaosXml({
        cli: configText(cfm), saosVersion: '10_12_00_0228', platform: 'cn5164', fetchImpl,
      });
      assert.equal(cfmPreview.validation.valid, false);
      assert.ok(cfmPreview.validation.details.some(item => item.code === 'leaf-mandatory'));
      await assert.rejects(previewSaosXml({
        cli: 'classifiers classifier CA filter-operation match-any\n'
          + 'no classifiers classifier CA filter-entry vtag-stack logical-not\n',
        saosVersion: '10_12_00_0228', platform: 'cn5164', fetchImpl,
      }), /XML conversion failed:.*pivot mismatch/);
      assert.equal(calls.filter(call => call.method === 'tools/call').length, 4);
      assert.ok(calls.filter(call => call.method === 'tools/call')
        .every(call => call.params.arguments.require_pivot_parity === true && !('prior' in call.params.arguments)));
    } finally {
      await client.close();
    }
  });
