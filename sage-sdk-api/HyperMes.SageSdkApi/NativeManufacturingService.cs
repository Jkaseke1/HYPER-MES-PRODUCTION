using Pastel.Evolution;
using System;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Data.SqlTypes;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Xml.Linq;

namespace SDK_Test
{
    public static class NativeManufacturingService
    {
        private sealed class WarehouseValuation
        {
            public Warehouse Warehouse { get; set; }
            public double Quantity { get; set; }
            public double UnitCost { get; set; }
            public GLAccount InventoryAccount { get; set; }
        }

        public static object LatestReference()
        {
            lock (SdkSession.OperationLock)
            {
                SdkSession.EnsureConnected();
                if (DatabaseContext.DBConnection == null) SdkSession.Reconnect();
                using (var cmd = new SqlCommand(
                    "SELECT ISNULL(MAX(TRY_CAST(SUBSTRING(cProcessRefNumber, 4, 20) AS int)), 0) " +
                    "FROM dbo._etblManufProcess WHERE cProcessRefNumber LIKE 'MFP[0-9]%';"))
                {
                    var latestNumber = Convert.ToInt32(DatabaseContext.ExecuteCommandScalar(cmd));
                    return new
                    {
                        prefix = "MFP",
                        latestNumber,
                        nextNumber = latestNumber + 1,
                        environment = SageRuntime.EnvironmentName,
                        companyDatabase = SageRuntime.CompanyDatabase
                    };
                }
            }
        }

        public static object Run(ManufacturingProcessRequest request, bool commit, bool reserve)
        {
            var mode = reserve ? "reserve" : "complete";
            lock (SdkSession.OperationLock)
            {
                ValidateRequest(request, commit);
                SdkSession.EnsureConnected();
                if (DatabaseContext.DBConnection == null) SdkSession.Reconnect();

                if (DatabaseContext.IsTransactionPending)
                    throw new InvalidOperationException("A Sage SQL transaction is already pending.");

                if (!DatabaseContext.BeginTran())
                    throw new InvalidOperationException("Cannot start native manufacturing transaction.");

                var connection = DatabaseContext.DBConnection;
                var transaction = DatabaseContext.DBTransaction;
                using (var dbCmd = new SqlCommand("SELECT DB_NAME()", connection, transaction))
                {
                    var databaseName = Convert.ToString(dbCmd.ExecuteScalar());
                    var expectedDb = SageRuntime.CompanyDatabase;
                    if (!string.Equals(databaseName, expectedDb, StringComparison.OrdinalIgnoreCase))
                    {
                        DatabaseContext.RollbackTran();
                        throw new InvalidOperationException("Connected Sage database does not match configured company database.");
                    }
                }
                object result;
                bool committed = false;
                string phase = "reference checks";
                int baselineStockCount = 0;
                int baselineGlCount = 0;
                int baselineDocumentCount = 0;

                try
                {
                    if (connection == null || transaction == null)
                        throw new InvalidOperationException("Native manufacturing transaction connection is unavailable.");

                    using (var lockCmd = new SqlCommand("DECLARE @r int; EXEC @r = sys.sp_getapplock @Resource=@Resource, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=0; SELECT @r;", connection, transaction))
                    {
                        lockCmd.Parameters.AddWithValue("@Resource", "HyperMesNativeMfg:" + request.ProcessReference);
                        if (Convert.ToInt32(lockCmd.ExecuteScalar()) < 0)
                            throw new InvalidOperationException("A native manufacturing operation is already running for " + request.ProcessReference + ".");
                    }

                    var persisted = Stock(request);
                    baselineStockCount = persisted.Rows.Count;
                    baselineGlCount = Gl(request).Rows.Count;
                    baselineDocumentCount = DocumentCount(request, connection, transaction);

                    if (persisted.Rows.Count > 0)
                    {
                        var state = VerifyPersisted(request, persisted, connection, transaction);
                        if (mode == "reserve" || state == "completed")
                        {
                            var alreadyResult = BridgeResult(request, persisted, "already-posted", state, connection, transaction);
                            return alreadyResult;
                        }
                    }
                    else if (HasAnyPosting(request, connection, transaction) || baselineDocumentCount != 0)
                    {
                        throw new InvalidOperationException("Manufacturing references already have partial postings or a document. Reconcile; never replay.");
                    }

                    if (mode == "complete" && persisted.Rows.Count == 0)
                        throw new InvalidOperationException("Native WIP draw is missing. Completion is blocked.");

                    int bomMasterId;
                    int bomStockLink;
                    using (var header = new SqlCommand(@"SELECT TOP 1 BomID, BomStockLink FROM dbo.BomMast WITH (HOLDLOCK) WHERE BomStockCode = @Code ORDER BY BomID", connection, transaction))
                    {
                        header.Parameters.AddWithValue("@Code", request.FinishedGoodCode);
                        using (var reader = header.ExecuteReader())
                        {
                            Require(reader.Read(), "Finished item has no Sage BOM header in BomMast: " + request.FinishedGoodCode);
                            bomMasterId = Convert.ToInt32(reader["BomID"]);
                            bomStockLink = Convert.ToInt32(reader["BomStockLink"]);
                        }
                    }

                    var outputItem = InventoryItem.GetByCode(request.FinishedGoodCode);
                    Require(outputItem != null && outputItem.ID == bomStockLink, "Finished item identity differs from BomMast.");
                    var resolvedDescription = FinishedGoodDescriptionHelper.Resolve(request.Description, request.FinishedGoodCode, outputItem.Description, 50);
                    Require(!outputItem.IsLotTracked && !outputItem.IsSerialTracked && !outputItem.IsServiceItem,
                        "Native manufacturing requires non-lot, non-serial finished stock items.");
                    Require(outputItem.CostingMethod == InventoryCostingMethod.Latest,
                        "Native manufacturing currently supports Latest-cost finished items only.");

                    var warehouse = new Warehouse("PD");
                    Require(warehouse.ID == 19, "PD warehouse identity differs (expected ID 19).");

                    var drawCode = new TransactionCode(Pastel.Evolution.Module.Inventory, "MFDR");
                    var makeCode = new TransactionCode(Pastel.Evolution.Module.Inventory, "MFMF");
                    Require(drawCode.DebitAccount != null && makeCode.CreditAccount != null
                        && makeCode.CreditAccount.ID == drawCode.DebitAccount.ID,
                        "Transaction codes MFDR and MFMF must share the same WIP account.");

                    var companyCurrency = ReadCompanyCurrency(connection, transaction);
                    var balances = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
                    var inventoryAccounts = new Dictionary<int, decimal>();
                    var componentUnitCosts = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);

                    if (mode == "complete")
                    {
                        foreach (var c in request.Components)
                        {
                            var item = InventoryItem.GetByCode(c.SageCode);
                            Require(item != null, "Component not found in Sage: " + c.SageCode);
                            var ctx = item.WarehouseContexts[warehouse];
                            Require(ctx != null, "Component has no PD warehouse context: " + c.SageCode);
                            balances[c.SageCode] = ctx.QtyOnHand;
                        }
                        foreach (DataRow r in Gl(request).Rows)
                        {
                            if (Convert.ToString(r["Id"]).Trim() == "MFDR" && I(r, "AccountLink") != drawCode.DebitAccount.ID)
                            {
                                var account = I(r, "AccountLink");
                                if (!inventoryAccounts.ContainsKey(account)) inventoryAccounts[account] = 0m;
                                inventoryAccounts[account] += D(r, "Credit") - D(r, "Debit");
                            }
                        }
                    }
                    else
                    {
                        foreach (var c in request.Components)
                        {
                            phase = "WIP draw " + c.SageCode;
                            var item = InventoryItem.GetByCode(c.SageCode);
                            Require(item != null, "Component not found in Sage: " + c.SageCode);
                            Require(!item.IsLotTracked && !item.IsSerialTracked && !item.IsServiceItem,
                                "Native manufacturing requires non-lot, non-serial component items: " + c.SageCode);

                            var context = item.WarehouseContexts[warehouse];
                            if (context == null || FreeQuantity(item, context, warehouse) < (double)c.Quantity)
                                throw new InvalidOperationException("Insufficient free PD stock: " + c.SageCode);

                            balances[c.SageCode] = context.QtyOnHand;
                            var unitCost = TrialUnitCost((decimal)context.UnitCost);
                            var lineAmount = TrialLineAmount(unitCost, c.Quantity);
                            componentUnitCosts[c.SageCode] = unitCost;

                            var tx = Prepare(item, warehouse, drawCode, request, ModuleID.MFDR, 0, (double)c.Quantity, (double)unitCost, lineAmount, resolvedDescription);
                            var group = context.Group ?? item.Group;
                            tx.OverrideDebitAccount = drawCode.DebitAccount;
                            tx.OverrideCreditAccount = group != null && group.StockAccountID > 0 ? group.StockAccount : drawCode.CreditAccount;
                            if (!tx.Post()) throw new InvalidOperationException("Native WIP draw failed for " + c.SageCode + ".");
                            RequireTransaction(connection, transaction);

                            phase = "verify WIP draw " + c.SageCode;
                            var row = Stock(request).Rows.Cast<DataRow>().Single(r => I(r, "AccountLink") == item.ID);
                            var amount = D(row, "Credit");
                            Require(amount > 0 && Math.Abs(amount - lineAmount) <= 0.000001m && D(row, "Quantity") == 0
                                && NearQuantity(D(row, "fMFPWIPQuantity"), c.Quantity), "WIP draw differs from expected native pattern.");
                            Require(NearQuantity((decimal)InventoryItem.GetByCode(c.SageCode).WarehouseContexts[warehouse].QtyOnHand, (decimal)balances[c.SageCode]),
                                "WIP draw unexpectedly changed physical stock.");
                            if (!inventoryAccounts.ContainsKey(tx.OverrideCreditAccount.ID)) inventoryAccounts[tx.OverrideCreditAccount.ID] = 0m;
                            inventoryAccounts[tx.OverrideCreditAccount.ID] += amount;
                        }
                    }

                    var draws = Stock(request).Rows.Cast<DataRow>().ToArray();
                    var actual = request.Components.Select(c =>
                    {
                        var item = InventoryItem.GetByCode(c.SageCode);
                        var row = draws.Single(r => I(r, "AccountLink") == item.ID);
                        var unitCost = componentUnitCosts.ContainsKey(c.SageCode)
                            ? componentUnitCosts[c.SageCode]
                            : D(row, "Credit") / c.Quantity;
                        return new ManufacturingProcessComponent
                        {
                            SageCode = c.SageCode,
                            Quantity = c.Quantity,
                            WarehouseId = warehouse.ID,
                            UnitCost = unitCost,
                            Description = c.Description ?? c.SageCode
                        };
                    }).ToArray();

                    var total = draws.Sum(r => D(r, "Credit"));

                    if (mode == "reserve")
                    {
                        VerifyPersisted(request, Stock(request), connection, transaction);
                        var reserveResult = BridgeResult(request, Stock(request), commit ? "posted" : "validated-rolled-back", "reserved", connection, transaction);
                        if (commit)
                        {
                            if (!DatabaseContext.CommitTran())
                                throw new InvalidOperationException("WIP draw commit failed; reconcile before retry.");
                            committed = true;
                        }
                        return reserveResult;
                    }

                    foreach (var c in actual)
                    {
                        phase = "WIP release " + c.SageCode;
                        var item = InventoryItem.GetByCode(c.SageCode);
                        var draw = draws.Single(r => I(r, "AccountLink") == item.ID);
                        var drawCredit = D(draw, "Credit");
                        var tx = Prepare(item, warehouse, makeCode, request, ModuleID.MFR4MF, (double)c.Quantity, -(double)c.Quantity, (double)c.UnitCost, drawCredit, resolvedDescription);
                        tx.GLDebitPosting += SuppressPrincipalLeg;
                        tx.GLCreditPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e) { SetTrialGlAmount((GLTransaction)e.GLTransaction, 0m, drawCredit); };
                        tx.OverrideCreditAccount = drawCode.DebitAccount;
                        if (!tx.Post()) throw new InvalidOperationException("Native WIP release failed for " + c.SageCode + ".");
                        RequireTransaction(connection, transaction);
                    }

                    phase = "finished goods";
                    outputItem = InventoryItem.GetByCode(request.FinishedGoodCode);
                    var valuation = new List<WarehouseValuation>();
                    foreach (WarehouseContext context in outputItem.WarehouseContexts)
                    {
                        if (context.QtyOnHand == 0) continue;
                        var group = context.Group ?? outputItem.Group;
                        valuation.Add(new WarehouseValuation
                        {
                            Warehouse = context.Warehouse,
                            Quantity = context.QtyOnHand,
                            UnitCost = context.UnitCost,
                            InventoryAccount = group != null && group.StockAccountID > 0 ? group.StockAccount : makeCode.DebitAccount
                        });
                    }

                    var varianceAccountId = Convert.ToInt32(Scalar("SELECT iDefStockCostVarianceAccID FROM dbo.StDfTbl"));
                    Require(varianceAccountId > 0, "Missing configured stock cost-variance account in StDfTbl.");
                    var varianceAccount = new GLAccount(varianceAccountId);

                    var beforeContext = outputItem.WarehouseContexts[warehouse];
                    var beforeOutput = beforeContext != null ? beforeContext.QtyOnHand : 0d;

                    var output = Prepare(outputItem, warehouse, makeCode, request, ModuleID.MFMF, (double)request.Quantity, 0, (double)(total / request.Quantity), total, resolvedDescription);
                    output.Operation = InventoryOperation.Increase;

                    var pdInventoryPosted = false;
                    var pdVariancePosted = false;
                    output.GLCostVarianceDebitPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e)
                    {
                        var entry = (GLTransaction)e.GLTransaction;
                        Require(!pdInventoryPosted && entry.Account != null, "Unexpected PD revaluation inventory leg.");
                        pdInventoryPosted = true;
                    };
                    output.GLCostVarianceCreditPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e)
                    {
                        var entry = (GLTransaction)e.GLTransaction;
                        Require(!pdVariancePosted && entry.Account != null && entry.Account.ID == varianceAccountId, "Unexpected PD revaluation variance leg.");
                        pdVariancePosted = true;
                    };
                    output.GLDebitPosting += SuppressPrincipalLeg;
                    output.OverrideCreditAccount = makeCode.DebitAccount;

                    GLTransaction principalTemplate = null;
                    output.GLCreditPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e)
                    {
                        var principal = (GLTransaction)e.GLTransaction;
                        Require(principal.Account != null && principal.Account.ID == makeCode.DebitAccount.ID
                            && Math.Abs((decimal)principal.Debit - total) <= 0.005m && principal.Credit == 0,
                            "Unexpected SDK output principal GL.");
                        SetTrialGlAmount(principal, total, 0);
                        principalTemplate = (GLTransaction)principal.Clone();
                    };

                    if (!output.Post()) throw new InvalidOperationException("Native finished-goods output posting failed.");
                    RequireTransaction(connection, transaction);
                    Require(pdInventoryPosted == pdVariancePosted, "SDK emitted an incomplete PD variance pair.");
                    Require(principalTemplate != null, "No principal output GL template captured.");

                    decimal totalRevaluation = 0m;
                    var revaluationByWarehouse = new List<object>();
                    var costPerWarehouse = Convert.ToBoolean(Scalar("SELECT bCostPerWarehouse FROM dbo.StDfTbl"));
                    foreach (var old in valuation)
                    {
                        var now = InventoryItem.GetByCode(request.FinishedGoodCode).WarehouseContexts[old.Warehouse];
                        Require(Near((decimal)now.QtyOnHand, (decimal)old.Quantity + (old.Warehouse.ID == warehouse.ID ? request.Quantity : 0m)),
                            "Unexpected stock change during revaluation.");
                        var rawDelta = (decimal)old.Quantity * ((decimal)now.UnitCost - (decimal)old.UnitCost);
                        totalRevaluation += rawDelta;
                        var delta = Math.Round(rawDelta, 3, MidpointRounding.AwayFromZero);

                        revaluationByWarehouse.Add(new
                        {
                            warehouseId = old.Warehouse.ID,
                            warehouseCode = old.Warehouse.Code,
                            quantityOnHand = old.Quantity,
                            oldUnitCost = old.UnitCost,
                            newUnitCost = now.UnitCost,
                            revaluationAmount = rawDelta,
                            inventoryAccountId = old.InventoryAccount.ID,
                            inventoryAccountCode = old.InventoryAccount.Code
                        });

                        if (old.Warehouse.ID == warehouse.ID || Math.Abs(delta) <= 0.0000001m) continue;
                        Require(!costPerWarehouse, "Unexpected other-warehouse revaluation when bCostPerWarehouse is enabled.");

                        var inventory = (GLTransaction)principalTemplate.Clone();
                        inventory.Account = old.InventoryAccount;
                        inventory.Debit = delta > 0 ? (double)delta : 0d;
                        inventory.Credit = delta < 0 ? (double)-delta : 0d;
                        SetHomeCurrencyAmounts(inventory);

                        var variance = (GLTransaction)principalTemplate.Clone();
                        variance.Account = varianceAccount;
                        variance.Debit = inventory.Credit;
                        variance.Credit = inventory.Debit;
                        SetHomeCurrencyAmounts(variance);

                        SetTrialGlAmount(inventory, delta > 0 ? delta : 0m, delta < 0 ? -delta : 0m);
                        SetTrialGlAmount(variance, delta < 0 ? -delta : 0m, delta > 0 ? delta : 0m);
                        Require(inventory.Post() && variance.Post(), "Other-warehouse variance posting failed.");
                        RequireTransaction(connection, transaction);
                    }

                    phase = "verify output";
                    var stock = Stock(request);
                    foreach (var c in actual)
                    {
                        var item = InventoryItem.GetByCode(c.SageCode);
                        var rows = stock.Rows.Cast<DataRow>().Where(r => I(r, "AccountLink") == item.ID).ToArray();
                        Require(rows.Length == 2 && rows.Any(r => Convert.ToString(r["Id"]).Trim() == "MFDR")
                            && rows.Any(r => Convert.ToString(r["Id"]).Trim() == "MFR4M"),
                            "Component draw or release row missing: " + c.SageCode);
                        Require(NearQuantity((decimal)InventoryItem.GetByCode(c.SageCode).WarehouseContexts[warehouse].QtyOnHand, (decimal)balances[c.SageCode] - c.Quantity),
                            "Physical component consumption mismatch: " + c.SageCode);
                    }

                    var receipt = stock.Rows.Cast<DataRow>().Single(r => Convert.ToString(r["Id"]).Trim() == "MFMF");
                    Require(I(receipt, "AccountLink") == bomStockLink && I(receipt, "WarehouseID") == 19
                        && Near(D(receipt, "Debit"), total) && NearQuantity(D(receipt, "Quantity"), request.Quantity)
                        && NearQuantity(D(receipt, "fMFPWIPQuantity"), 0m) && NearQuantity(D(receipt, "fJCWIPQuantity"), 0m),
                        "Output value, quantity, or WIP mismatch.");

                    var afterOutputContext = InventoryItem.GetByCode(request.FinishedGoodCode).WarehouseContexts[warehouse];
                    Require(afterOutputContext != null && NearQuantity((decimal)afterOutputContext.QtyOnHand, (decimal)beforeOutput + request.Quantity),
                        "Output PD stock balance mismatch.");

                    phase = "GL reconciliation";
                    var gl = Gl(request).Rows.Cast<DataRow>().ToArray();
                    var glRoundingLines = Math.Max(1, actual.Length + valuation.Count);
                    Require(NearRoundedSum(gl.Sum(r => D(r, "Debit")) - gl.Sum(r => D(r, "Credit")), 0m, glRoundingLines), "GL does not balance.");
                    Require(NearRoundedSum(gl.Where(r => I(r, "AccountLink") == drawCode.DebitAccount.ID).Sum(r => D(r, "Debit") - D(r, "Credit")), 0m, actual.Length),
                        "Order WIP has not cleared.");

                    foreach (var account in inventoryAccounts)
                    {
                        Require(Near(gl.Where(r => Convert.ToString(r["Id"]).Trim() == "MFDR" && I(r, "AccountLink") == account.Key)
                            .Sum(r => D(r, "Credit") - D(r, "Debit")), account.Value),
                            "Raw inventory GL direction/value mismatch.");
                    }

                    var outputGl = gl.Where(r => Convert.ToString(r["Id"]).Trim() == "MFMF").ToArray();
                    Require(outputGl.Any(r => I(r, "AccountLink") == makeCode.DebitAccount.ID && Near(D(r, "Debit"), total) && D(r, "Credit") == 0m),
                        "Missing principal finished-goods debit.");
                    Require(Near(outputGl.Sum(r => D(r, "Debit") - D(r, "Credit")), total),
                        "Output and its revaluation allocations do not reconcile.");

                    var postedRevaluation = outputGl.Where(r => I(r, "AccountLink") == varianceAccountId).Sum(r => D(r, "Credit") - D(r, "Debit"));
                    Require(Math.Abs(postedRevaluation - totalRevaluation) <= 0.005m * Math.Max(1, valuation.Count),
                        "Warehouse cost revaluations are incomplete.");

                    var releaseGl = gl.Where(r => Convert.ToString(r["Id"]).Trim() == "MFR4M").ToArray();
                    Require(releaseGl.Length == actual.Length && releaseGl.All(r => I(r, "AccountLink") == drawCode.DebitAccount.ID && D(r, "Debit") == 0m)
                        && NearRoundedSum(releaseGl.Sum(r => D(r, "Credit")), total, actual.Length), "WIP release GL differs from native pattern.");

                    phase = "manufacturing document";
                    if (request.UatValidationFault == "before-document" && !commit)
                        throw new InvalidOperationException("Injected validation-only document failure; completion must roll back.");
                    WriteDocument(request, actual, draws, total, resolvedDescription, connection, transaction);
                    RequireTransaction(connection, transaction);
                    Require(DocumentCount(request, connection, transaction) == 1, "Manufacturing document missing.");

                    var documentEvidence = VerifyDocument(request, draws, total, connection, transaction);
                    var glSummary = BuildGlSummary(gl, connection, transaction);

                    result = new
                    {
                        status = commit ? "posted" : "validated-rolled-back",
                        stage = "completed",
                        environment = SageRuntime.EnvironmentName,
                        companyDatabase = SageRuntime.CompanyDatabase,
                        companyCurrency,
                        processReference = request.ProcessReference,
                        finishedGoodCode = request.FinishedGoodCode,
                        quantity = request.Quantity,
                        componentCostDrawn = total,
                        componentValue = total,
                        finishedGoodsReceiptValue = total,
                        unitCost = total / request.Quantity,
                        wipNet = 0m,
                        revaluedWarehouses = valuation.Count,
                        existingStockRevaluation = totalRevaluation,
                        postedVarianceGlRevaluation = postedRevaluation,
                        revaluationByWarehouse = revaluationByWarehouse.ToArray(),
                        glSummaryByTypeAndAccount = glSummary,
                        stockRows = stock.Rows.Count,
                        glRows = gl.Length,
                        document = documentEvidence,
                        message = "Native manufacturing completion and document reconciled."
                    };

                    if (commit)
                    {
                        if (!DatabaseContext.CommitTran())
                            throw new InvalidOperationException("Manufacturing completion commit failed; reconcile before retry.");
                        committed = true;
                    }
                    return result;
                }
                catch (Exception ex)
                {
                    throw new InvalidOperationException("Native manufacturing failed at " + phase + ". Reconcile before any retry. " + ex.Message, ex);
                }
                finally
                {
                    if (!committed && DatabaseContext.IsTransactionPending)
                    {
                        if (!DatabaseContext.RollbackTran())
                            throw new InvalidOperationException("Rollback could not be verified; stop and reconcile Sage.");
                    }
                    if (!commit)
                    {
                        Require(Stock(request).Rows.Count == baselineStockCount
                            && Gl(request).Rows.Count == baselineGlCount
                            && DocumentCount(request) == baselineDocumentCount,
                            "Rollback did not restore prior Sage state.");
                    }
                }
            }
        }

        private static void ValidateRequest(ManufacturingProcessRequest r, bool commit)
        {
            if (r == null) throw new InvalidOperationException("Manufacturing request is required.");
            if (string.IsNullOrWhiteSpace(r.ProcessReference)) throw new InvalidOperationException("ProcessReference is required.");
            if (string.IsNullOrWhiteSpace(r.FinishedGoodCode)) throw new InvalidOperationException("FinishedGoodCode is required.");
            if (r.Quantity <= 0) throw new InvalidOperationException("Quantity must be greater than zero.");
            if (r.WarehouseId != 19) throw new InvalidOperationException("WarehouseId must be 19 (PD).");
            if (r.Components == null || r.Components.Length == 0) throw new InvalidOperationException("Components are required.");
            if (r.Components.Any(c => c == null || string.IsNullOrWhiteSpace(c.SageCode) || c.Quantity <= 0 || c.WarehouseId != 19))
                throw new InvalidOperationException("Every component must specify a valid SageCode, positive quantity, and WarehouseId 19.");
            if (r.Components.Select(c => c.SageCode.Trim().ToUpperInvariant()).Distinct().Count() != r.Components.Length)
                throw new InvalidOperationException("Duplicate component SageCode entries are not allowed.");

            if (commit)
            {
                if (!r.ConfirmPost) throw new InvalidOperationException("Native commit confirmation required.");
                SageRuntime.EnsureWriteAllowed("/api/v1/manufacturing-processes/native/post");
            }
        }

        private static string RunScalarString(string sql, SqlConnection connection, SqlTransaction transaction)
        {
            object val;
            if (connection != null && connection.State == System.Data.ConnectionState.Open)
            {
                using (var cmd = new SqlCommand(sql, connection, transaction))
                {
                    val = cmd.ExecuteScalar();
                }
            }
            else
            {
                using (var cmd = new SqlCommand(sql))
                {
                    val = DatabaseContext.ExecuteCommandScalar(cmd);
                }
            }
            var code = val == null || val == DBNull.Value ? null : Convert.ToString(val).Trim();
            return string.IsNullOrWhiteSpace(code) ? null : code;
        }

        internal static string ReadCompanyCurrency(SqlConnection connection = null, SqlTransaction transaction = null)
        {
            try
            {
                var home = RunScalarString(
                    "SELECT TOP 1 LTRIM(RTRIM(cHomeCurrency)) FROM dbo.Entities WHERE cHomeCurrency IS NOT NULL AND LTRIM(RTRIM(cHomeCurrency)) <> ''",
                    connection, transaction);
                if (!string.IsNullOrWhiteSpace(home))
                    return home;
            }
            catch { }

            try
            {
                return RunScalarString(@"
                    IF OBJECT_ID('dbo.Currency') IS NOT NULL
                    BEGIN
                        IF COL_LENGTH('dbo.Currency', 'cCurrencyCode') IS NOT NULL AND COL_LENGTH('dbo.Currency', 'bHomeCurrency') IS NOT NULL
                            SELECT TOP 1 LTRIM(RTRIM(cCurrencyCode)) FROM dbo.Currency WHERE bHomeCurrency = 1;
                        ELSE IF COL_LENGTH('dbo.Currency', 'CurrencyCode') IS NOT NULL AND COL_LENGTH('dbo.Currency', 'bHomeCurrency') IS NOT NULL
                            SELECT TOP 1 LTRIM(RTRIM(CurrencyCode)) FROM dbo.Currency WHERE bHomeCurrency = 1;
                        ELSE IF COL_LENGTH('dbo.Currency', 'CurrencyCode') IS NOT NULL
                            SELECT TOP 1 LTRIM(RTRIM(CurrencyCode)) FROM dbo.Currency ORDER BY CurrencyLink;
                        ELSE IF COL_LENGTH('dbo.Currency', 'cCurrencyCode') IS NOT NULL
                            SELECT TOP 1 LTRIM(RTRIM(cCurrencyCode)) FROM dbo.Currency ORDER BY 1;
                    END", connection, transaction);
            }
            catch
            {
                return null;
            }
        }

        private static object[] BuildGlSummary(DataRow[] gl, SqlConnection connection, SqlTransaction transaction)
        {
            var accountCodes = new Dictionary<int, string>();
            using (var cmd = new SqlCommand("SELECT AccountLink, Master_Sub_Account FROM dbo.Accounts", connection, transaction))
            using (var reader = cmd.ExecuteReader())
            {
                while (reader.Read())
                {
                    accountCodes[Convert.ToInt32(reader["AccountLink"])] = Convert.ToString(reader["Master_Sub_Account"]).Trim();
                }
            }

            return gl
                .GroupBy(r => new { Id = Convert.ToString(r["Id"]).Trim(), AccountLink = I(r, "AccountLink") })
                .OrderBy(g => g.Key.Id, StringComparer.Ordinal)
                .ThenBy(g => g.Key.AccountLink)
                .Select(g =>
                {
                    var debit = g.Sum(r => D(r, "Debit"));
                    var credit = g.Sum(r => D(r, "Credit"));
                    string accCode;
                    accountCodes.TryGetValue(g.Key.AccountLink, out accCode);
                    return (object)new
                    {
                        id = g.Key.Id,
                        accountId = g.Key.AccountLink,
                        accountCode = accCode ?? "",
                        rowCount = g.Count(),
                        debit,
                        credit,
                        net = debit - credit
                    };
                })
                .ToArray();
        }

        private static string VerifyPersisted(ManufacturingProcessRequest r, DataTable stock, SqlConnection connection, SqlTransaction transaction)
        {
            var rows = stock.Rows.Cast<DataRow>().ToArray();
            var n = r.Components.Length;
            Require(rows.Length == n || rows.Length == 2 * n + 1, "Native ledger is partial, mixed, or duplicated. Reconcile; do not replay.");
            Require(rows.All(x => Convert.ToString(x["Reference"]).Trim() == r.InventoryReference && Convert.ToString(x["cReference2"]).Trim() == r.InventoryReference2),
                "Native reference collision.");

            var draws = rows.Where(x => Convert.ToString(x["Id"]).Trim() == "MFDR").ToArray();
            Require(draws.Length == n, "Existing issue is not complete native manufacturing WIP.");
            foreach (var c in r.Components)
            {
                var id = InventoryItem.GetByCode(c.SageCode).ID;
                var draw = draws.Where(x => I(x, "AccountLink") == id).ToArray();
                Require(draw.Length == 1 && I(draw[0], "WarehouseID") == c.WarehouseId && Near(D(draw[0], "Quantity"), 0m)
                    && Math.Abs(D(draw[0], "fMFPWIPQuantity") - c.Quantity) <= 0.000001m && D(draw[0], "Credit") > 0m
                    && D(draw[0], "Debit") == 0m && D(draw[0], "fJCWIPQuantity") == 0m,
                    "Saved native draw differs from MES snapshot.");
                if (rows.Length > n)
                {
                    var release = rows.Where(x => Convert.ToString(x["Id"]).Trim() == "MFR4M" && I(x, "AccountLink") == id).ToArray();
                    Require(release.Length == 1 && I(release[0], "WarehouseID") == c.WarehouseId && Math.Abs(D(release[0], "Quantity") - c.Quantity) <= 0.000001m
                        && Math.Abs(D(release[0], "fMFPWIPQuantity") + c.Quantity) <= 0.000001m && Near(D(release[0], "Credit"), D(draw[0], "Credit"))
                        && D(release[0], "Debit") == 0m && D(release[0], "fJCWIPQuantity") == 0m,
                        "Saved native release differs from its draw.");
                }
            }

            var total = draws.Sum(x => D(x, "Credit"));
            var gl = Gl(r).Rows.Cast<DataRow>().ToArray();
            var wip = new TransactionCode(Pastel.Evolution.Module.Inventory, "MFDR").DebitAccount.ID;
            Require(Near(gl.Where(x => Convert.ToString(x["Id"]).Trim() == "MFDR").Sum(x => D(x, "Debit")), total)
                && Near(gl.Where(x => Convert.ToString(x["Id"]).Trim() == "MFDR").Sum(x => D(x, "Credit")), total),
                "Saved native draw GL is incomplete.");

            if (rows.Length == n)
            {
                Require(DocumentCount(r, connection, transaction) == 0 && gl.Length == 2 * n
                    && Near(gl.Where(x => I(x, "AccountLink") == wip).Sum(x => D(x, "Debit") - D(x, "Credit")), total),
                    "Saved reservation/document state is ambiguous.");
                return "reserved";
            }

            var output = rows.Where(x => Convert.ToString(x["Id"]).Trim() == "MFMF").ToArray();
            Require(output.Length == 1 && I(output[0], "AccountLink") == InventoryItem.GetByCode(r.FinishedGoodCode).ID
                && I(output[0], "WarehouseID") == r.WarehouseId
                && Math.Abs(D(output[0], "Quantity") - r.Quantity) <= 0.000001m && Near(D(output[0], "Debit"), total) && D(output[0], "Credit") == 0m,
                "Saved output differs from MES order.");

            var fgAccount = new TransactionCode(Pastel.Evolution.Module.Inventory, "MFMF").DebitAccount.ID;
            var releaseGl = gl.Where(x => Convert.ToString(x["Id"]).Trim() == "MFR4M").ToArray();
            var outputGl = gl.Where(x => Convert.ToString(x["Id"]).Trim() == "MFMF").ToArray();
            Require(releaseGl.Length == n && releaseGl.All(x => I(x, "AccountLink") == wip && D(x, "Debit") == 0m)
                && NearRoundedSum(releaseGl.Sum(x => D(x, "Credit")), total, n), "Saved WIP release GL differs.");
            Require(outputGl.Any(x => I(x, "AccountLink") == fgAccount && Near(D(x, "Debit"), total) && D(x, "Credit") == 0m)
                && Near(outputGl.Sum(x => D(x, "Debit") - D(x, "Credit")), total), "Saved MFMF GL differs.");
            Require(NearRoundedSum(gl.Sum(x => D(x, "Debit") - D(x, "Credit")), 0m, Math.Max(1, gl.Length)), "Saved GL does not balance.");
            Require(NearRoundedSum(gl.Where(x => I(x, "AccountLink") == wip).Sum(x => D(x, "Debit") - D(x, "Credit")), 0m, n), "Saved WIP has not cleared.");

            VerifyDocument(r, draws, total, connection, transaction);
            return "completed";
        }

        private static object BridgeResult(ManufacturingProcessRequest r, DataTable stock, string status, string stage, SqlConnection connection, SqlTransaction transaction)
        {
            var draws = stock.Rows.Cast<DataRow>().Where(x => Convert.ToString(x["Id"]).Trim() == "MFDR").ToArray();
            var total = draws.Sum(x => D(x, "Credit"));
            object doc = stage == "completed" ? VerifyDocument(r, draws, total, connection, transaction) : null;
            var gl = Gl(r).Rows.Cast<DataRow>().ToArray();
            var companyCurrency = ReadCompanyCurrency(connection, transaction);
            return new
            {
                status,
                stage,
                environment = SageRuntime.EnvironmentName,
                companyDatabase = SageRuntime.CompanyDatabase,
                companyCurrency,
                processReference = r.ProcessReference,
                finishedGoodCode = r.FinishedGoodCode,
                quantity = r.Quantity,
                componentCostDrawn = total,
                componentValue = total,
                finishedGoodsReceiptValue = stage == "completed" ? total : 0m,
                unitCost = total / r.Quantity,
                wipNet = 0m,
                glSummaryByTypeAndAccount = BuildGlSummary(gl, connection, transaction),
                document = doc,
                message = stage == "reserved"
                    ? "Native manufacturing WIP draw reconciled."
                    : "Native manufacturing completion and document reconciled.",
                components = r.Components.Select(c => new
                {
                    sageCode = c.SageCode,
                    quantity = c.Quantity,
                    warehouseId = c.WarehouseId,
                    unitCost = D(draws.Single(x => I(x, "AccountLink") == InventoryItem.GetByCode(c.SageCode).ID), "Credit") / c.Quantity
                }).ToArray()
            };
        }

        private static object VerifyDocument(ManufacturingProcessRequest r, DataRow[] draws, decimal total, SqlConnection connection, SqlTransaction transaction)
        {
            using (var c = new SqlCommand(@"SELECT m.idManufProcess, m.cProcessRefNumber, m.cOtherRefNumber,
                    b.BomStockCode, m.iStatus, m.fQtyManufactured, m.iManufWarehouseID, p.ProjectCode
                FROM dbo._etblManufProcess m JOIN dbo.BomMast b ON b.BomID = m.iBOMMasterID
                LEFT JOIN dbo.Project p ON p.ProjectLink = m.iProjectID
                WHERE m.cProcessRefNumber IN (@Reference, @External) OR m.cOtherRefNumber IN (@Reference, @External);
                SELECT l.iManufProcessID, l.iAction, l.iInvItemID, l.iWarehouseID, l.fQuantity, l.fCost,
                    l.fLineCost, l.bProcessed, l.cReference
                FROM dbo._etblManufProcessLine l JOIN dbo._etblManufProcess m ON m.idManufProcess = l.iManufProcessID
                WHERE m.cProcessRefNumber IN (@Reference, @External) OR m.cOtherRefNumber IN (@Reference, @External);",
                connection, transaction))
            {
                c.Parameters.AddWithValue("@Reference", r.ProcessReference);
                c.Parameters.AddWithValue("@External", r.ExternalReference ?? r.ProcessReference);
                var data = new DataSet();
                using (var adapter = new SqlDataAdapter(c)) adapter.Fill(data);
                Require(data.Tables.Count == 2 && data.Tables[0].Rows.Count == 1, "Manufacturing document reference is missing or ambiguous.");
                var doc = data.Tables[0].Rows[0];
                Require(Convert.ToString(doc["cProcessRefNumber"]).Trim() == r.ProcessReference
                    && Convert.ToString(doc["BomStockCode"]).Trim() == r.FinishedGoodCode
                    && Convert.ToString(doc["iStatus"]).Trim() == "2"
                    && Math.Abs(D(doc, "fQtyManufactured") - r.Quantity) <= 0.000001m
                    && I(doc, "iManufWarehouseID") == r.WarehouseId
                    && Convert.ToString(doc["ProjectCode"]).Trim() == "GRA",
                    "Saved manufacturing document identity or project differs.");

                var lines = data.Tables[1].Rows.Cast<DataRow>().ToArray();
                Require(lines.Length == r.Components.Length + 1 &&
                    lines.All(x => I(x, "iManufProcessID") == I(doc, "idManufProcess")
                        && Convert.ToBoolean(x["bProcessed"]) && I(x, "iWarehouseID") == r.WarehouseId
                        && Convert.ToString(x["cReference"]).Trim() == r.ProcessReference),
                    "Saved manufacturing document lines are incomplete or ambiguous.");

                foreach (var component in r.Components)
                {
                    var itemId = InventoryItem.GetByCode(component.SageCode).ID;
                    var line = lines.Where(x => I(x, "iAction") == 1 && I(x, "iInvItemID") == itemId).ToArray();
                    var amount = D(draws.Single(x => I(x, "AccountLink") == itemId), "Credit");
                    Require(line.Length == 1 && Math.Abs(D(line[0], "fQuantity") - component.Quantity) <= 0.000001m
                        && Math.Abs(D(line[0], "fLineCost") - amount) <= 0.000001m,
                        "Saved manufacturing document component differs: " + component.SageCode);
                }

                var output = lines.Where(x => I(x, "iAction") == 2 &&
                    I(x, "iInvItemID") == InventoryItem.GetByCode(r.FinishedGoodCode).ID).ToArray();
                Require(output.Length == 1 && Math.Abs(D(output[0], "fQuantity") - r.Quantity) <= 0.000001m
                    && Math.Abs(D(output[0], "fLineCost") - total) <= 0.000001m,
                    "Saved manufacturing document output differs.");

                return new
                {
                    documentId = I(doc, "idManufProcess"),
                    processReference = Convert.ToString(doc["cProcessRefNumber"]).Trim(),
                    externalReference = Convert.ToString(doc["cOtherRefNumber"]).Trim(),
                    item = Convert.ToString(doc["BomStockCode"]).Trim(),
                    warehouse = I(doc, "iManufWarehouseID"),
                    quantity = D(doc, "fQtyManufactured")
                };
            }
        }

        private static void WriteDocument(ManufacturingProcessRequest r, ManufacturingProcessComponent[] components, DataRow[] draws, decimal total, string resolvedDescription, SqlConnection connection, SqlTransaction transaction)
        {
            int projectLink;
            using (var c = new SqlCommand("SELECT ProjectLink FROM dbo.Project WHERE ProjectCode = @ProjectCode AND ActiveProject = 1", connection, transaction))
            {
                c.Parameters.AddWithValue("@ProjectCode", "GRA");
                var value = c.ExecuteScalar();
                if (value == null || value == DBNull.Value)
                    throw new InvalidOperationException("Active Sage project GRA was not found; manufacturing document was not written.");
                projectLink = Convert.ToInt32(value);
            }

            var xml = new XElement("components", components.Select(c => new XElement("component",
                new XAttribute("sage_code", c.SageCode),
                new XAttribute("quantity", c.Quantity),
                new XAttribute("unit_cost", c.UnitCost),
                new XAttribute("warehouse_id", c.WarehouseId),
                new XAttribute("description", c.Description ?? c.SageCode))));

            using (var c = new SqlCommand("dbo.PostManufacturingProcessDocumentV1", connection, transaction))
            {
                c.CommandType = CommandType.StoredProcedure;
                c.Parameters.AddWithValue("@ProcessReference", r.ProcessReference);
                c.Parameters.AddWithValue("@ExternalReference", r.ExternalReference ?? r.ProcessReference);
                c.Parameters.AddWithValue("@FinishedGoodCode", r.FinishedGoodCode);
                c.Parameters.AddWithValue("@Quantity", (double)r.Quantity);
                c.Parameters.AddWithValue("@WarehouseID", r.WarehouseId);
                c.Parameters.AddWithValue("@UnitCost", (double)(total / r.Quantity));
                c.Parameters.AddWithValue("@TransactionDate", r.TransactionDate.Date);
                c.Parameters.AddWithValue("@Description", string.IsNullOrWhiteSpace(resolvedDescription) ? "MES native manufacturing" : resolvedDescription);
                c.Parameters.Add("@Components", SqlDbType.Xml).Value = xml.ToString(SaveOptions.DisableFormatting);
                c.Parameters.AddWithValue("@ProjectID", projectLink);
                c.ExecuteScalar();
            }

            using (var c = new SqlCommand(@"UPDATE l SET cReference = @Reference FROM dbo._etblManufProcessLine l
                JOIN dbo._etblManufProcess m ON m.idManufProcess = l.iManufProcessID WHERE m.cProcessRefNumber = @Reference; SELECT @@ROWCOUNT;", connection, transaction))
            {
                c.Parameters.AddWithValue("@Reference", r.ProcessReference);
                Require(Convert.ToInt32(c.ExecuteScalar()) == components.Length + 1, "Document line references were not recorded.");
            }

            foreach (var component in components)
            {
                var itemId = InventoryItem.GetByCode(component.SageCode).ID;
                var amount = D(draws.Single(x => I(x, "AccountLink") == itemId), "Credit");
                using (var c = new SqlCommand(@"UPDATE l SET fCost = @UnitCost, fLineCost = @LineCost
                    FROM dbo._etblManufProcessLine l JOIN dbo._etblManufProcess m ON m.idManufProcess = l.iManufProcessID
                    WHERE m.cProcessRefNumber = @Reference AND m.cOtherRefNumber = @External AND l.iAction = 1 AND l.iInvItemID = @Item;
                    SELECT @@ROWCOUNT;", connection, transaction))
                {
                    c.Parameters.AddWithValue("@UnitCost", (double)component.UnitCost);
                    c.Parameters.AddWithValue("@LineCost", (double)amount);
                    c.Parameters.AddWithValue("@Reference", r.ProcessReference);
                    c.Parameters.AddWithValue("@External", r.ExternalReference ?? r.ProcessReference);
                    c.Parameters.AddWithValue("@Item", itemId);
                    Require(Convert.ToInt32(c.ExecuteScalar()) == 1, "Document component cost is missing or ambiguous.");
                }
            }
        }

        private static void SuppressPrincipalLeg(TransactionBase sender, TransactionBase.GLPostingEventArgs e) { e.Posted = true; }

        private static void SetHomeCurrencyAmounts(GLTransaction tx)
        {
            foreach (var name in new[] { "ForeignDebit", "ForeignCredit" })
            {
                var p = typeof(GLTransaction).GetProperty(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                if (p == null || p.PropertyType != typeof(double))
                    throw new InvalidOperationException("SDK currency compatibility field missing.");
                p.SetValue(tx, name == "ForeignDebit" ? tx.Debit : tx.Credit, null);
            }
        }

        private static void SetTrialGlAmount(GLTransaction gl, decimal debit, decimal credit)
        {
            gl.Debit = (double)debit;
            gl.Credit = (double)credit;
            var field = typeof(GLTransaction).GetField("tran", BindingFlags.NonPublic | BindingFlags.Instance);
            if (field == null) throw new InvalidOperationException("SDK GL field is unavailable.");
            var transaction = field.GetValue(gl);
            if (transaction == null) throw new InvalidOperationException("SDK GL transaction is unavailable.");
            foreach (var entry in new[] { new { Name = "Debit", Value = debit }, new { Name = "Credit", Value = credit } })
            {
                var property = transaction.GetType().GetProperty(entry.Name);
                if (property == null || !property.CanWrite || property.PropertyType != typeof(SqlDouble))
                    throw new InvalidOperationException("SDK GL amount field is unavailable: " + entry.Name);
                property.SetValue(transaction, new SqlDouble((double)entry.Value), null);
            }
        }

        private static InventoryTransaction Prepare(InventoryItem item, Warehouse warehouse, TransactionCode code,
            ManufacturingProcessRequest r, ModuleID module, double qty, double wip, double cost, decimal lineAmount, string resolvedDescription)
        {
            var tx = new InventoryTransaction
            {
                InventoryItem = item,
                Warehouse = warehouse,
                TransactionCode = code,
                ModID = module,
                Operation = InventoryOperation.Decrease,
                Quantity = qty,
                UnitCost = cost,
                Date = r.TransactionDate.Date,
                Reference = r.InventoryReference,
                Reference2 = r.InventoryReference2,
                Description = string.IsNullOrWhiteSpace(resolvedDescription) ? ("MES " + r.ProcessReference) : resolvedDescription,
                PostToGL = true
            };
            Property("QuantityWIP").SetValue(tx, module == ModuleID.MFDR ? wip : 0.0, null);
            Property("UnitSellingPrice").SetValue(tx, cost, null);
            double amount = 0;
            tx.BeforePost += delegate
            {
                var tran = typeof(InventoryTransaction).GetField("tran", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(tx);
                var amountProperty = tran.GetType().GetProperty(module == ModuleID.MFMF ? "Debit" : "Credit");
                if (amountProperty == null || !amountProperty.CanWrite || amountProperty.PropertyType != typeof(SqlDouble))
                    throw new InvalidOperationException("SDK amount field is unavailable.");
                amountProperty.SetValue(tran, new SqlDouble((double)lineAmount), null);
                amount = (double)lineAmount;
                tran.GetType().GetProperty("JCWIPQuantity").SetValue(tran, new SqlDouble(0), null);
                tran.GetType().GetProperty("MFPWIPQuantity").SetValue(tran, new SqlDouble(wip), null);
            };
            if (module == ModuleID.MFDR)
            {
                tx.GLDebitPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e) { SetTrialGlAmount((GLTransaction)e.GLTransaction, (decimal)amount, 0m); };
                tx.GLCreditPosting += delegate(TransactionBase s, TransactionBase.GLPostingEventArgs e) { SetTrialGlAmount((GLTransaction)e.GLTransaction, 0m, (decimal)amount); };
            }
            return tx;
        }

        private static PropertyInfo Property(string name)
        {
            var p = typeof(InventoryTransaction).GetProperty(name, BindingFlags.NonPublic | BindingFlags.Instance);
            if (p == null || p.GetSetMethod(true) == null)
                throw new InvalidOperationException("SDK compatibility field missing: " + name);
            return p;
        }

        private static double FreeQuantity(InventoryItem item, WarehouseContext context, Warehouse warehouse)
        {
            using (var c = new SqlCommand("SELECT COALESCE(SUM(QtyMFPWIP), 0) FROM dbo._etblStockQtys WHERE StockID = @Stock AND WhseID = @Warehouse"))
            {
                c.Parameters.AddWithValue("@Stock", item.ID);
                c.Parameters.AddWithValue("@Warehouse", warehouse.ID);
                return context.QtyFree - Convert.ToDouble(DatabaseContext.ExecuteCommandScalar(c));
            }
        }

        private static decimal TrialUnitCost(decimal cost)
        {
            var rounded = Math.Round(cost, 6, MidpointRounding.AwayFromZero);
            if (rounded <= 0) throw new InvalidOperationException("Component PD unit cost must be positive.");
            return rounded;
        }

        private static decimal TrialLineAmount(decimal unitCost, decimal quantity)
        {
            var amount = Math.Round(unitCost * quantity, 3, MidpointRounding.AwayFromZero);
            if (amount <= 0) throw new InvalidOperationException("Component line amount must be positive.");
            return amount;
        }

        private static bool HasAnyPosting(ManufacturingProcessRequest r, SqlConnection connection, SqlTransaction transaction)
        {
            using (var c = new SqlCommand("SELECT (SELECT COUNT(*) FROM dbo.PostST WHERE Reference IN (@Ref, @Process)) + (SELECT COUNT(*) FROM dbo.PostGL WHERE Reference IN (@Ref, @Process))", connection, transaction))
            {
                c.Parameters.AddWithValue("@Ref", r.InventoryReference);
                c.Parameters.AddWithValue("@Process", r.ProcessReference);
                return Convert.ToInt32(c.ExecuteScalar()) > 0;
            }
        }

        private static string Filter(ManufacturingProcessRequest r)
        {
            return string.Format("Reference = '{0}' AND cReference2 = '{1}'",
                (r.InventoryReference ?? "").Replace("'", "''"),
                (r.InventoryReference2 ?? "").Replace("'", "''"));
        }

        private static DataTable Stock(ManufacturingProcessRequest r) => InventoryTransaction.List(Filter(r));
        private static DataTable Gl(ManufacturingProcessRequest r) => GLTransaction.List(Filter(r));
        private static int I(DataRow r, string c) => Convert.ToInt32(r[c]);
        private static decimal D(DataRow r, string c) => Convert.ToDecimal(r[c]);
        private static bool Near(decimal a, decimal b) => Math.Abs(a - b) <= 0.005m;
        private static bool NearRoundedSum(decimal a, decimal b, int lineCount) => Math.Abs(a - b) <= 0.005m * Math.Max(1, lineCount);
        private static bool NearQuantity(decimal a, decimal b) => Math.Abs(a - b) <= 0.000001m;
        private static void Require(bool ok, string message) { if (!ok) throw new InvalidOperationException(message); }
        private static object Scalar(string sql) { using (var c = new SqlCommand(sql)) return DatabaseContext.ExecuteCommandScalar(c); }
        private static void RequireTransaction(SqlConnection connection, SqlTransaction transaction)
        {
            if (!DatabaseContext.IsTransactionPending || DatabaseContext.DBConnection != connection || DatabaseContext.DBTransaction != transaction)
                throw new InvalidOperationException("Sage SQL transaction was lost during native posting.");
        }

        private static int DocumentCount(ManufacturingProcessRequest r)
        {
            using (var c = new SqlCommand("SELECT COUNT(*) FROM dbo._etblManufProcess WHERE cProcessRefNumber = @Reference OR cOtherRefNumber = @External"))
            {
                c.Parameters.AddWithValue("@Reference", r.ProcessReference);
                c.Parameters.AddWithValue("@External", r.ExternalReference ?? r.ProcessReference);
                return Convert.ToInt32(DatabaseContext.ExecuteCommandScalar(c));
            }
        }

        private static int DocumentCount(ManufacturingProcessRequest r, SqlConnection connection, SqlTransaction transaction)
        {
            using (var c = new SqlCommand("SELECT COUNT(*) FROM dbo._etblManufProcess WHERE cProcessRefNumber = @Reference OR cOtherRefNumber = @External", connection, transaction))
            {
                c.Parameters.AddWithValue("@Reference", r.ProcessReference);
                c.Parameters.AddWithValue("@External", r.ExternalReference ?? r.ProcessReference);
                return Convert.ToInt32(c.ExecuteScalar());
            }
        }
    }
}
