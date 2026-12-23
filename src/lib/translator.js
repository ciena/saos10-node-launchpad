export const DEFAULT_TRANSLATOR_URL = 'https://dgwl7tykn828q.cloudfront.net/mcp';
export const DEFAULT_SAOS_VERSION = '10_12_00_0228';
const PROTOCOL_VERSION = '2025-06-18';

function decodeMessage(text, contentType) {
  const raw = contentType.includes('text/event-stream')
    ? text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
    : text;
  const message = JSON.parse(raw);
  if (message.error) throw new Error(`Translator MCP error ${message.error.code}: ${message.error.message}`);
  return message.result ?? {};
}

function validateTarget({ cli, saosVersion, platform }) {
  if (!cli.trim()) throw new Error('Enter SAOS CLI configuration before validating.');
  if (!/^\d+_\d+_\d+_\d+$/.test(saosVersion)) throw new Error('SAOS release must use the format 10_12_00_0228.');
  if (!/^[A-Za-z0-9_-]+$/.test(platform)) throw new Error('Enter a valid translator platform identifier, such as cn5164.');
}

function translatorClient(signal, fetchImpl) {
  let requestId = 0;
  let sessionId = '';
  let validatorVersion = '';

  const post = async (method, params, notification = false) => {
    const body = { jsonrpc: '2.0', method, params };
    if (!notification) body.id = ++requestId;
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    let response;
    try {
      response = await fetchImpl(DEFAULT_TRANSLATOR_URL, {
        method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit',
      });
    } catch (error) {
      if (signal?.aborted || !(error instanceof TypeError)) throw error;
      const local = globalThis.location?.protocol === 'file:';
      throw new Error(`Cannot reach the SAOS Translator. ${local
        ? 'This HTML file is open locally; online validation needs internet access and the service must allow browser requests from a local file (CORS origin "null").'
        : 'Online validation needs internet access and the service must allow requests from this page (CORS).'} Check network/VPN access. If it still fails, open https://dgwl7tykn828q.cloudfront.net/ and paste the configuration there. Your configuration has not been validated.`, { cause: error });
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`SAOS Translator returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
    }
    validatorVersion = response.headers.get('x-app-version') || validatorVersion;
    if (notification) return {};
    sessionId = response.headers.get('mcp-session-id') || sessionId;
    return decodeMessage(await response.text(), response.headers.get('content-type') || 'application/json');
  };

  const initialize = async () => {
    const initialized = await post('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'saos10-node-launchpad', version: 'standalone' },
    });
    if (!validatorVersion && typeof initialized.serverInfo?.version === 'string') {
      validatorVersion = initialized.serverInfo.version;
    }
    await post('notifications/initialized', {}, true);
  };
  const close = async () => {
    if (!sessionId) return '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetchImpl(DEFAULT_TRANSLATOR_URL, {
        method: 'DELETE',
        headers: { 'mcp-session-id': sessionId, 'mcp-protocol-version': PROTOCOL_VERSION },
        credentials: 'omit',
        signal: controller.signal,
      });
      if (response.status === 405) return 'The translator does not allow explicit session termination; session lifetime is controlled by the server.';
      if (!response.ok) return `Translator session termination returned HTTP ${response.status}; session closure is unconfirmed.`;
      return '';
    } catch {
      return 'Could not confirm translator session termination; session lifetime is controlled by the server.';
    } finally {
      clearTimeout(timeout);
    }
  };
  return { post, initialize, close, version: () => validatorVersion };
}

async function withTranslator(signal, fetchImpl, action) {
  const client = translatorClient(signal, fetchImpl);
  let result;
  let failure;
  let failed = false;
  try {
    await client.initialize();
    result = await action(client);
    if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
  } catch (error) {
    failure = error;
    failed = true;
  }
  const sessionWarning = await client.close();
  if (failed) {
    if (!sessionWarning) throw failure;
    const error = new Error(`${failure instanceof Error ? failure.message : String(failure)} ${sessionWarning}`, { cause: failure });
    error.name = 'TranslatorSessionCleanupError';
    throw error;
  }
  if (signal?.aborted) {
    const error = new DOMException('Request aborted', 'AbortError');
    if (!sessionWarning) throw error;
    const combined = new Error(`Request cancelled. ${sessionWarning}`, { cause: error });
    combined.name = 'TranslatorSessionCleanupError';
    throw combined;
  }
  return sessionWarning ? { ...result, sessionWarning } : result;
}

function toolPayload(call) {
  const text = Array.isArray(call.content)
    ? call.content.filter(item => item && typeof item.text === 'string').map(item => item.text).join('')
    : '';
  if (call.isError) throw new Error(text || 'SAOS Translator could not process the request.');
  if (call.structuredContent) return call.structuredContent;
  if (text) {
    try { return JSON.parse(text); }
    catch (error) { throw new Error(`SAOS Translator returned invalid validation data: ${String(error)}`); }
  }
  return undefined;
}

export async function validateSaosCli({ cli, saosVersion, platform, priorCli = '', signal, fetchImpl = fetch }) {
  validateTarget({ cli, saosVersion, platform });
  return withTranslator(signal, fetchImpl, async client => {
    const { post } = client;
    const call = await post('tools/call', {
      name: 'validate_cli',
      arguments: { saos_version: saosVersion, platform, cli,
        ...(priorCli.trim() ? { prior: [{ format: 'cli', text: priorCli }] } : {}) },
    });
    const payload = toolPayload(call);
    if (!payload || typeof payload !== 'object' || !payload.result || typeof payload.result.valid !== 'boolean') {
      throw new Error('SAOS Translator response did not contain a validation verdict.');
    }
    if (priorCli.trim() && (!Array.isArray(payload.result.prior) || payload.result.prior.length !== 1
      || payload.result.prior[0]?.index !== 0 || !Number.isSafeInteger(payload.result.prior[0]?.errors)
      || payload.result.prior[0].errors < 0)) {
      throw new Error('SAOS Translator did not return a valid prior-configuration verdict.');
    }
    return { ...payload.result, validatorVersion: client.version() };
  });
}

export async function previewSaosXml({ cli, saosVersion, platform, signal, fetchImpl = fetch }) {
  validateTarget({ cli, saosVersion, platform });
  return withTranslator(signal, fetchImpl, async client => {
    const discovered = await client.post('tools/list', {});
    const converter = Array.isArray(discovered.tools)
      ? discovered.tools.find(tool => tool?.name === 'convert_cli') : undefined;
    if (converter?.inputSchema?.properties?.require_pivot_parity?.type !== 'boolean') {
      throw new Error('XML preview unavailable: this translator does not advertise the required pivot parity check. No configuration was sent for conversion.');
    }
    const payload = toolPayload(await client.post('tools/call', {
      name: 'convert_cli',
      arguments: { saos_version: saosVersion, platform, cli, convert_to: 'xml', require_pivot_parity: true },
    }));
    if (!payload || typeof payload !== 'object' || typeof payload.ok !== 'boolean'
      || !payload.validation || typeof payload.validation.valid !== 'boolean'
      || (payload.validation.message != null && typeof payload.validation.message !== 'string')
      || (payload.validation.details != null && (!Array.isArray(payload.validation.details)
        || payload.validation.details.some(item => !item || typeof item !== 'object'
          || ['severity', 'code', 'message', 'src_line'].some(key => item[key] != null && typeof item[key] !== 'string')
          || (item.line != null && typeof item.line !== 'number'))))) {
      throw new Error('SAOS Translator returned an invalid conversion response.');
    }
    if (!payload.ok) {
      const message = typeof payload.validation.message === 'string' ? payload.validation.message : 'Conversion failed.';
      throw new Error(`XML conversion failed: ${message}`);
    }
    if (typeof payload.data !== 'string' || !payload.data.trim()) {
      throw new Error('SAOS Translator did not return XML for the preview.');
    }
    return { xml: payload.data, validation: payload.validation, validatorVersion: client.version() };
  });
}
