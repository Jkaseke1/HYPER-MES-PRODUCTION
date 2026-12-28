// syncSagePriceLists.js - Pulls live Sage Evolution selling price lists into Supabase (sage_selling_prices)
const { sql, sageConfig, supabase } = require('./lib/db');

function inferCurrency(listName) {
  const upper = String(listName || '').toUpperCase();
  if (upper.includes('ZIG') || upper.includes('ZWG')) return 'ZWG';
  if (upper.includes('RAND') || upper.includes('ZAR')) return 'ZAR';
  return 'USD';
}

async function syncSagePriceLists() {
  console.log('💲 Syncing live Sage selling price lists into PlantControl...');
  const pool = await sql.connect(sageConfig);
  const result = await pool.request().query(`
    SELECT
      pl.IDPriceListName AS price_list_id,
      LTRIM(RTRIM(pl.cName)) AS price_list_name,
      LTRIM(RTRIM(s.Code)) AS item_code,
      LTRIM(RTRIM(s.Description_1)) AS description,
      ISNULL(p.fExclPrice, 0) AS excl_price,
      ISNULL(p.fInclPrice, 0) AS incl_price
    FROM dbo._etblPriceListPrices p
    JOIN dbo._etblPriceListName pl ON pl.IDPriceListName = p.iPriceListNameID
    JOIN dbo.StkItem s ON s.StockLink = p.iStockID
    WHERE s.Code IS NOT NULL
      AND LTRIM(RTRIM(s.Code)) <> ''
      AND (ISNULL(p.fInclPrice, 0) > 0 OR ISNULL(p.fExclPrice, 0) > 0)
      AND pl.IDPriceListName <> 25
    ORDER BY pl.IDPriceListName, s.Code
  `);

  const nowIso = new Date().toISOString();
  const rows = (result.recordset || []).map((r) => ({
    price_list_id: Number(r.price_list_id),
    price_list_name: String(r.price_list_name || `List ${r.price_list_id}`).trim(),
    item_code: String(r.item_code || '').trim().toUpperCase(),
    description: String(r.description || '').trim() || null,
    excl_price: Math.round(Number(r.excl_price || 0) * 10000) / 10000,
    incl_price: Math.round(Number(r.incl_price || 0) * 10000) / 10000,
    currency: inferCurrency(r.price_list_name),
    synced_at: nowIso,
  }));

  const CHUNK_SIZE = 250;
  let upserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const { error } = await supabase
      .from('sage_selling_prices')
      .upsert(chunk, { onConflict: 'price_list_id,item_code' });
    if (error) {
      throw new Error(`Failed upserting sage_selling_prices chunk ${i}: ${error.message}`);
    }
    upserted += chunk.length;
  }

  console.log(`  ✓ Synced ${upserted} live Sage selling price rows into PlantControl.`);
  return { synced: upserted };
}

module.exports = { syncSagePriceLists };

if (require.main === module) {
  syncSagePriceLists()
    .then(() => {
      console.log('✅ Sage price list sync complete!');
      process.exit(0);
    })
    .catch((err) => {
      console.error('❌ Sage price list sync failed:', err.message);
      process.exit(1);
    });
}
