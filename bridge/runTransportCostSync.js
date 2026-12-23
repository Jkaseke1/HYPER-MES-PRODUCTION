// One-shot read-only Sage PostAP transporter cost & payment sync runner.
// Usage on Sage server: node runTransportCostSync.js

require('dotenv').config();
const { syncSageTransportCosts } = require('./sageTransportCostSync');

(async () => {
  try {
    console.log('Starting read-only Sage PostAP transporter cost & payment sync...');
    const result = await syncSageTransportCosts();
    console.log('Sync complete:', JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Sync failed:', err.message);
    process.exit(1);
  }
})();
