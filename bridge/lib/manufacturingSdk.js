const http = require('http');
const https = require('https');

function requestJson(urlString, body) {
  const key = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
  if (!key) return Promise.reject(new Error('Sage SDK API credential is unavailable.'));
  const url = new URL(urlString);
  const payload = body === undefined ? null : JSON.stringify(body);
  const postingOutcomeUnknown = payload !== null;
  function requestError(message, statusCode, response) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.response = response;
    error.postingOutcomeUnknown = postingOutcomeUnknown;
    return error;
  }
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: payload === null ? 'GET' : 'POST',
      headers: { 'X-Hyper-Api-Key': key, ...(payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }) },
    }, response => {
      let text = '';
      response.on('aborted', () => reject(requestError('Sage manufacturing response was interrupted. Reconcile before retrying.', response.statusCode)));
      response.on('error', error => {
        error.postingOutcomeUnknown = postingOutcomeUnknown;
        reject(error);
      });
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => {
        try {
          let result;
          try {
            result = JSON.parse(text);
          } catch {
            const hint = response.statusCode === 404
              ? 'Required SDK endpoint is missing. Configure the updated manufacturing SDK before retrying.'
              : 'SDK returned an empty or invalid JSON response. Reconcile Sage before retrying any posting request.';
            throw requestError(`Sage manufacturing API HTTP ${response.statusCode} at ${url.pathname}: ${hint}`, response.statusCode);
          }
          if (response.statusCode < 200 || response.statusCode >= 300) {
            throw requestError(`Sage manufacturing API HTTP ${response.statusCode} at ${url.pathname}: ${result?.exceptionMessage || result?.message || result?.Message || 'request failed'}`, response.statusCode, result);
          }
          if (!result || typeof result !== 'object' || Array.isArray(result)) {
            throw requestError(`Sage manufacturing API HTTP ${response.statusCode} at ${url.pathname}: Expected a JSON object.`, response.statusCode);
          }
          if (payload === null && process.env.BRIDGE_ENFORCE_SAGE_IDENTITY === 'true' &&
              (result.environment !== process.env.SAGE_EXPECTED_ENVIRONMENT || result.companyDatabase !== process.env.SAGE_EXPECTED_COMPANY_DATABASE)) {
            throw new Error('Sage manufacturing ledger identity does not match the enforced target.');
          }
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
    request.setTimeout(120000, () => request.destroy(requestError('Sage manufacturing request timed out. Reconcile before retrying.')));
    request.on('error', error => {
      error.postingOutcomeUnknown = postingOutcomeUnknown;
      reject(error);
    });
    if (payload !== null) request.write(payload);
    request.end();
  });
}

module.exports = { requestJson };
