// Only return fixed diagnostics to the browser. Provider errors, URLs and
// request bodies can contain API keys or visitor data.
const defaultUrl = 'https://openrouter.ai/api/v1/chat/completions';
let lastIssue = null;
let retryAt = 0;

function settings() {
  const url = process.env.OPEN_AI_API_URL?.trim() || defaultUrl;
  const key = process.env.OPEN_AI_API_KEY?.trim();
  const model = process.env.OPEN_AI_API_MODEL?.trim();
  const requested = Boolean(key || model || url !== defaultUrl);
  let error = null;
  if (requested) {
    if (!key) error = 'Set OPEN_AI_API_KEY to the API key from your provider.';
    else if (!model) error = 'Set OPEN_AI_API_MODEL to a model ID available to your account.';
    else if (!URL.canParse(url) || !['https:', 'http:'].includes(new URL(url).protocol)) {
      error = 'Set OPEN_AI_API_URL to the full HTTP or HTTPS chat completions endpoint.';
    }
  }
  return { url, key, model, requested, error };
}

function getLlmStatus() {
  const { requested, error } = settings();
  return {
    configured: requested && !error,
    issue: error || (requested ? lastIssue : null)
  };
}

function httpIssue(status) {
  const hint = {
    400: 'Check OPEN_AI_API_MODEL and confirm the endpoint supports chat completions.',
    401: 'The provider rejected the API key. Check or replace OPEN_AI_API_KEY.',
    402: 'Check your provider’s billing balance and credit limit.',
    403: 'Check that your API key has permission to use OPEN_AI_API_MODEL.',
    404: 'Check the chat completions path in OPEN_AI_API_URL and the model ID in OPEN_AI_API_MODEL.',
    413: 'The log batch is too large. Choose a model with a larger context window.',
    422: 'Check the model ID and chat completions format supported by your provider.',
    429: 'Check the provider’s rate limits and remaining quota. The analyzer will retry automatically.'
  };
  return 'HTTP ' + status + '. ' + (hint[status] || (status >= 500
    ? 'The provider is unavailable. Check its status and try again later.'
    : 'Check the provider endpoint, key and model settings.'));
}

function failed(message) {
  if (lastIssue !== message) console.warn('LLM unavailable.', message);
  lastIssue = message;
  retryAt = Date.now() + 60000;
  return null;
}

async function requestAnalysis(prompt, test = false) {
  const { url, key, model, requested, error } = settings();
  if (!requested || error || (!test && Date.now() < retryAt)) return null;
  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(30000),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + key,
        'HTTP-Referer': 'https://github.com/tamilupk/web-traffic-map',
        'X-Title': 'Web Traffic Map'
      },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] })
    });
  } catch (error) {
    return failed(error.name === 'TimeoutError'
      ? 'The provider took longer than 30 seconds. Check its availability or try a faster model.'
      : 'Cannot reach the provider. Check OPEN_AI_API_URL, the network connection and TLS certificate.');
  }
  if (!response.ok) return failed(httpIssue(response.status));
  try {
    const data = await response.json();
    const text = data.choices[0].message.content;
    const result = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
    if (typeof result.threat_found !== 'boolean' || (result.threat_found && (
      !['low', 'medium', 'high', 'critical'].includes(result.threat_level) ||
      !Number.isFinite(result.risk_score) || typeof result.summary !== 'string' ||
      !Array.isArray(result.findings) || !result.findings.every(item => typeof item === 'string') ||
      (result.explanation != null && typeof result.explanation !== 'string')
    ))) throw new Error('Invalid result');
    lastIssue = null;
    retryAt = 0;
    return result;
  } catch {
    return failed('The provider returned an unexpected response. Verify OPEN_AI_API_URL and choose a chat model that can return JSON.');
  }
}

// Explicit admin action only. No log entries are sent in this check.
async function testLlm() {
  return Boolean(await requestAnalysis('Return exactly this JSON object: {"threat_found":false}', true));
}

module.exports = { getLlmStatus, requestAnalysis, testLlm };
