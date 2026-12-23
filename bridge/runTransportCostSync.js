// Combined read-only Sage Transport Cost & Cashbook Freight sync runner.
// Syncs:
//   1. PostAP (APTx charges & CBAP payments) for mapped transporter accounts
//   2. PostGL 2300-DEB-2355 (direct CB cashbook freight payouts bypassing Supplier AP)
// Usage on Sage server: node runTransportCostSync.js

require('dotenv').config();
const { syncSageTransportCosts } = require('./sageTransportCostSync');
const { syncSageFreightCashbook } = require('./syncSageFreightCashbook');

(async () => {
  try {
    console.log('1/2 Syncing read-only Sage PostAP transporter costs & payments...');
    const apResult = await syncSageTransportCosts();
    console.log('PostAP Sync OK:', JSON.stringify(apResult));

    console.log('2/2 Syncing read-only Sage Cashbook Freight (2300-DEB-2355)...');
    const cbResult = await syncSageFreightCashbook();
    console.log('Cashbook Freight Sync OK:', JSON.stringify(cbResult));

    process.exit(0);
  } catch (err) {
    console.error('Sync failed:', err.message);
    process.exit(1);
  }
})();
