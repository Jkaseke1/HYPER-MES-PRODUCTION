function manufacturingEndpoint(batch) {
  const fallback = process.env.SAGE_SDK_API_BASE_URL || 'http://127.0.0.1:5088';
  const configured = process.env.SAGE_MANUFACTURING_SDK_BATCH_ENDPOINTS;
  if (!configured) return fallback.replace(/\/+$/, '');
  const routes = JSON.parse(configured);
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) throw new Error('Invalid manufacturing SDK batch routing.');
  if (!Object.prototype.hasOwnProperty.call(routes, batch)) throw new Error('This batch is outside the configured manufacturing trial scope.');
  const target = new URL(routes[batch]);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('Trial manufacturing SDK must be a local loopback endpoint.');
  }
  return target.origin;
}
const ALLOWED_UAT_DATABASES = new Set(['Hyperfeeds 2026 UAT', 'Hyperfeeds UAT Bench 20261124']);
const PRODUCTION_SUPABASE_HOST = 'nxlhgpqtmgixhazihapz.supabase.co';
const PRODUCTION_DATABASE = 'Hyperfeeds 2024';

function isProductionNativeAllowed(hostname) {
  return process.env.SAGE_PRODUCTION_NATIVE_MANUFACTURING_ENABLED === 'true'
    && hostname === PRODUCTION_SUPABASE_HOST
    && process.env.SAGE_EXPECTED_ENVIRONMENT === 'Production'
    && process.env.SAGE_EXPECTED_COMPANY_DATABASE === PRODUCTION_DATABASE;
}

function isNativeManufacturingBatch(batch) {
  if (process.env.SAGE_NATIVE_MANUFACTURING_ENABLED !== 'true') return false;
  const hostname = new URL(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).hostname;
  const isUat = hostname === 'appyuqxetlphuxfybmus.supabase.co'
    && process.env.SAGE_EXPECTED_ENVIRONMENT === 'UAT'
    && ALLOWED_UAT_DATABASES.has(process.env.SAGE_EXPECTED_COMPANY_DATABASE);
  if (!isUat && !isProductionNativeAllowed(hostname)) {
    throw new Error('Native manufacturing is restricted to the verified UAT bridge.');
  }
  const batches = (process.env.SAGE_NATIVE_MANUFACTURING_BATCHES || '').split(',').map(s => s.trim()).filter(Boolean);
  if (isUat && !batches.length) throw new Error('Native UAT manufacturing requires an explicit batch scope.');
  if (!batches.length) return true;
  return batches.includes(batch);
}
module.exports = { ALLOWED_UAT_DATABASES, PRODUCTION_DATABASE, isProductionNativeAllowed, manufacturingEndpoint, isNativeManufacturingBatch };
