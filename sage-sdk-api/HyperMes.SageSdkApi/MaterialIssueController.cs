using Pastel.Evolution;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Data.SqlTypes;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Web.Http;

namespace SDK_Test
{
    [RoutePrefix("api/v1/material-issues")]
    public class MaterialIssueController : ApiController
    {
        private static readonly ConcurrentDictionary<string, bool> PostedReferences =
            new ConcurrentDictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        private static readonly object IssueTransactionLock = new object();

        [HttpPost]
        [Route("validate")]
        public IHttpActionResult ValidateMaterialIssue(MaterialIssueRequest request)
        {
            var error = ValidateRequest(request);
            if (error != null)
                return BadRequest(error);

            try
            {
                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();
                    lock (IssueTransactionLock)
                    {
                        BeginSdkTransaction();
                        try
                        {
                            var preparedLines = PrepareTransactionsWithReconnect(request);
                            DatabaseContext.RollbackTran();
                            return Ok(new
                            {
                                status = "validated",
                                environment = SageRuntime.EnvironmentName,
                                action = "material-issue",
                                sageConnection = "verified",
                                sagePosting = "not performed",
                                message = "Validated against Sage " + SageRuntime.EnvironmentName + ". No material issue was posted.",
                                materialIssue = IssueSummary(request, preparedLines)
                            });
                        }
                        finally
                        {
                            RollbackPendingSdkTransaction();
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                return Content(HttpStatusCode.BadRequest, new
                {
                    status = "invalid",
                    action = "material-issue",
                    message = ex.Message
                });
            }
        }

        [HttpPost]
        [Route("post")]
        public IHttpActionResult PostMaterialIssue(MaterialIssueRequest request)
        {
            var error = ValidateRequest(request);
            if (error != null)
                return BadRequest(error);
            if (!request.ConfirmPost)
                return BadRequest("Posting is blocked. Set confirmPost to true only after approval.");

            var reference = request.Reference.Trim();
            if (!PostedReferences.TryAdd(reference, true))
                return StatusCode(HttpStatusCode.Conflict);

            try
            {
                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();
                    lock (IssueTransactionLock)
                    {
                        BeginSdkTransaction();
                        try
                        {
                            var preparedLines = PrepareTransactionsWithReconnect(request);
                            foreach (var line in preparedLines)
                            {
                                if (!line.Transaction.Post())
                                    throw new InvalidOperationException("Sage could not post material issue line " + line.ItemCode + ".");
                            }
                            if (!DatabaseContext.CommitTran())
                                throw new InvalidOperationException("Sage could not commit the material issue transaction.");

                            return Ok(new
                            {
                                status = "posted",
                                environment = SageRuntime.EnvironmentName,
                                action = "material-issue",
                                postingMode = "sdk-inventory-transaction",
                                sagePosting = "completed",
                                message = "Material issue posted to Sage " + SageRuntime.EnvironmentName + " through the Evolution SDK.",
                                materialIssue = IssueSummary(request, preparedLines)
                            });
                        }
                        finally
                        {
                            RollbackPendingSdkTransaction();
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                bool removed;
                PostedReferences.TryRemove(reference, out removed);
                return Content(HttpStatusCode.InternalServerError, new
                {
                    status = "failed",
                    environment = SageRuntime.EnvironmentName,
                    action = "material-issue",
                    message = "Sage " + SageRuntime.EnvironmentName + " could not post this material issue.",
                    exception = ex.GetType().FullName,
                    exceptionMessage = ex.Message
                });
            }
        }

        private static List<PreparedIssueLine> PrepareTransactions(MaterialIssueRequest request)
        {
            var warehouse = new Warehouse(request.Warehouse.Trim().ToUpperInvariant());
            var transactionCode = new TransactionCode(Pastel.Evolution.Module.Inventory, GetTransactionCode(request));
            var issueDate = request.IssueDate == default(DateTime) ? DateTime.Today : request.IssueDate.Date;
            var preparedLines = new List<PreparedIssueLine>();

            foreach (var line in request.Lines)
            {
                var item = new InventoryItem(line.ItemCode.Trim().ToUpperInvariant());
                var context = item.WarehouseContexts[warehouse];
                if (context == null)
                    throw new InvalidOperationException("Sage has no warehouse context for " + item.Code + " in " + warehouse.Code + ".");
                if (context.QtyOnHand < (double)line.Quantity)
                    throw new InvalidOperationException("Insufficient Sage stock for " + item.Code + " in " + warehouse.Code + ": " + context.QtyOnHand + " available, " + line.Quantity + " requested.");

                var transaction = new InventoryTransaction
                {
                    InventoryItem = item,
                    Warehouse = warehouse,
                    TransactionCode = transactionCode,
                    Operation = InventoryOperation.Decrease,
                    Quantity = (double)line.Quantity,
                    UnitCost = context.AverageUnitCost,
                    Date = issueDate,
                    Reference = request.Reference.Trim(),
                    Reference2 = request.Reference2 ?? "",
                    Description = FirstNonBlank(line.Description, "Material issue").Trim(),
                    PostToGL = true
                };

                if (!transaction.Validate())
                    throw new InvalidOperationException("Sage rejected material issue validation for " + item.Code + ".");

                preparedLines.Add(new PreparedIssueLine
                {
                    ItemCode = item.Code,
                    Quantity = line.Quantity,
                    AvailableQuantity = context.QtyOnHand,
                    SageAverageUnitCost = context.AverageUnitCost,
                    Transaction = transaction
                });
            }
            return preparedLines;
        }

        private static List<PreparedIssueLine> PrepareTransactionsWithReconnect(MaterialIssueRequest request)
        {
            try
            {
                return PrepareTransactions(request);
            }
            catch (Exception ex) when (SdkSession.IsRecoverableConnectionError(ex))
            {
                // Validation/setup has not posted any inventory transaction. Reset the
                // abandoned SDK transaction, reconnect, then prepare once more.
                RollbackPendingSdkTransaction();
                SdkSession.Reconnect();
                BeginSdkTransaction();
                return PrepareTransactions(request);
            }
        }

        private static string ValidateRequest(MaterialIssueRequest request)
        {
            if (request == null) return "A JSON material-issue request is required.";
            if (string.IsNullOrWhiteSpace(request.Reference)) return "Reference is required.";
            if (string.IsNullOrWhiteSpace(request.Warehouse)) return "Warehouse is required.";
            if (request.Lines == null || request.Lines.Length == 0) return "At least one material-issue line is required.";
            foreach (var line in request.Lines)
            {
                if (line == null || string.IsNullOrWhiteSpace(line.ItemCode)) return "Every material-issue line requires ItemCode.";
                if (line.Quantity <= 0) return "Every material-issue quantity must be greater than zero.";
            }
            return null;
        }

        private static void BeginSdkTransaction()
        {
            try
            {
                if (!DatabaseContext.BeginTran())
                    throw new InvalidOperationException("Sage could not start the material issue transaction.");
            }
            catch (EvolutionException ex) when (SdkSession.IsRecoverableConnectionError(ex))
            {
                // The transaction has not started, so one reconnect/retry is safe.
                SdkSession.Reconnect();
                if (!DatabaseContext.BeginTran())
                    throw new InvalidOperationException("Sage could not start the material issue transaction after reconnecting.");
            }
        }

        private static void RollbackPendingSdkTransaction()
        {
            if (DatabaseContext.IsTransactionPending)
                DatabaseContext.RollbackTran();
        }

        private static string GetTransactionCode(MaterialIssueRequest request)
        {
            var transactionCode = string.IsNullOrWhiteSpace(request.TransactionCode) ? "MFDR" : request.TransactionCode.Trim().ToUpperInvariant();
            if (!string.Equals(transactionCode, "MFDR", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Material issues must use Sage transaction code MFDR.");
            return transactionCode;
        }

        private static object IssueSummary(MaterialIssueRequest request, IEnumerable<PreparedIssueLine> preparedLines)
        {
            return new
            {
                reference = request.Reference.Trim(),
                reference2 = request.Reference2,
                warehouse = request.Warehouse.Trim().ToUpperInvariant(),
                transactionCode = GetTransactionCode(request),
                issueDate = request.IssueDate == default(DateTime) ? DateTime.Today : request.IssueDate.Date,
                lineCount = preparedLines.Count(),
                totalQuantity = preparedLines.Sum(line => line.Quantity),
                lines = preparedLines.Select(line => new { itemCode = line.ItemCode, quantity = line.Quantity, availableQuantity = line.AvailableQuantity, sageAverageUnitCost = line.SageAverageUnitCost })
            };
        }

        private static string FirstNonBlank(params string[] values)
        {
            foreach (var value in values)
                if (!string.IsNullOrWhiteSpace(value)) return value;
            return "";
        }

        [HttpPost]
        [Route("reverse-wip/validate")]
        public IHttpActionResult ValidateWipReversal(MaterialIssueWipReversalRequest request)
        {
            return ExecuteWipReversal(request, false);
        }

        [HttpPost]
        [Route("reverse-wip/post")]
        public IHttpActionResult PostWipReversal(MaterialIssueWipReversalRequest request)
        {
            return ExecuteWipReversal(request, true);
        }

        private IHttpActionResult ExecuteWipReversal(MaterialIssueWipReversalRequest request, bool commit)
        {
            var validationError = ValidateWipReversalRequest(request, commit);
            if (validationError != null)
                return BadRequest(validationError);

            var originalRef = request.OriginalReference.Trim();
            var processRef = request.ProcessReference.Trim();
            var reversalRef = string.IsNullOrWhiteSpace(request.ReversalReference)
                ? ("REV-" + originalRef)
                : request.ReversalReference.Trim();
            var warehouseCode = string.IsNullOrWhiteSpace(request.Warehouse)
                ? "PD"
                : request.Warehouse.Trim().ToUpperInvariant();

            if (reversalRef.Length > 50)
                return BadRequest("ReversalReference must be 50 characters or fewer.");

            try
            {
                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();
                    if (DatabaseContext.DBConnection == null) SdkSession.Reconnect();

                    lock (IssueTransactionLock)
                    {
                        if (DatabaseContext.IsTransactionPending)
                            throw new InvalidOperationException("A Sage SQL transaction is already pending.");

                        BeginSdkTransaction();
                        var committed = false;
                        try
                        {
                            var connection = DatabaseContext.DBConnection;
                            var transaction = DatabaseContext.DBTransaction;
                            if (connection == null || transaction == null)
                                throw new InvalidOperationException("Sage SQL transaction connection is unavailable.");

                            using (var dbCmd = new SqlCommand("SELECT DB_NAME()", connection, transaction))
                            {
                                var dbName = Convert.ToString(dbCmd.ExecuteScalar());
                                if (!string.Equals(dbName, SageRuntime.CompanyDatabase, StringComparison.OrdinalIgnoreCase))
                                    throw new InvalidOperationException("Connected Sage database (" + dbName + ") does not match configured company database (" + SageRuntime.CompanyDatabase + ").");
                            }

                            using (var lockCmd = new SqlCommand(
                                "DECLARE @r int; EXEC @r = sys.sp_getapplock @Resource=@Resource, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=0; SELECT @r;",
                                connection, transaction))
                            {
                                lockCmd.Parameters.AddWithValue("@Resource", "HyperMesWipReversal:" + originalRef);
                                if (Convert.ToInt32(lockCmd.ExecuteScalar()) < 0)
                                    throw new InvalidOperationException("A WIP reversal is already running for " + originalRef + ".");
                            }

                            // 1. Idempotency check: never double-reverse
                            int existingReversalRows;
                            using (var checkRev = new SqlCommand(
                                "SELECT (SELECT COUNT(*) FROM dbo.PostST WHERE Reference = @RevRef) + (SELECT COUNT(*) FROM dbo.PostGL WHERE Reference = @RevRef)",
                                connection, transaction))
                            {
                                checkRev.Parameters.AddWithValue("@RevRef", reversalRef);
                                existingReversalRows = Convert.ToInt32(checkRev.ExecuteScalar());
                            }
                            if (existingReversalRows > 0)
                            {
                                DatabaseContext.RollbackTran();
                                return Ok(new
                                {
                                    status = "already-reversed",
                                    environment = SageRuntime.EnvironmentName,
                                    companyDatabase = SageRuntime.CompanyDatabase,
                                    originalReference = originalRef,
                                    reversalReference = reversalRef,
                                    existingRows = existingReversalRows,
                                    message = "Reversal reference " + reversalRef + " already exists in Sage. No duplicate reversal was posted."
                                });
                            }

                            // 2. Guard: ensure no manufacturing document or MFMF finished goods exist
                            using (var docCheck = new SqlCommand(
                                "SELECT COUNT(*) FROM dbo._etblManufProcess WHERE cProcessRefNumber = @ProcRef",
                                connection, transaction))
                            {
                                docCheck.Parameters.AddWithValue("@ProcRef", processRef);
                                if (Convert.ToInt32(docCheck.ExecuteScalar()) > 0)
                                    throw new InvalidOperationException("A manufacturing document already exists for " + processRef + ". Cannot reverse WIP draw.");
                            }

                            using (var nonDrawCheck = new SqlCommand(
                                "SELECT COUNT(*) FROM dbo.PostST WHERE Reference = @OrigRef AND (RTRIM(LTRIM(Id)) <> 'MFDR' OR Quantity <> 0 OR Debit <> 0)",
                                connection, transaction))
                            {
                                nonDrawCheck.Parameters.AddWithValue("@OrigRef", originalRef);
                                if (Convert.ToInt32(nonDrawCheck.ExecuteScalar()) > 0)
                                    throw new InvalidOperationException("Original reference " + originalRef + " has non-draw or completed rows in PostST. Reconcile manually.");
                            }

                            var warehouse = new Warehouse(warehouseCode);
                            var drawCode = new TransactionCode(Pastel.Evolution.Module.Inventory, "MFDR");
                            if (drawCode.DebitAccount == null || drawCode.CreditAccount == null)
                                throw new InvalidOperationException("Sage transaction code MFDR is missing DebitAccount or CreditAccount.");

                            // 3. Load exact original MFDR WIP draw rows from PostST
                            var originalDraws = new List<OriginalWipDrawLine>();
                            using (var drawCmd = new SqlCommand(
                                @"SELECT p.AutoIdx, p.TxDate, p.AccountLink, s.Code AS ItemCode, s.Description_1,
                                         ISNULL(p.cReference2, '') AS cReference2, p.Credit, p.fMFPWIPQuantity, p.WarehouseID
                                  FROM dbo.PostST p
                                  JOIN dbo.StkItem s ON s.StockLink = p.AccountLink
                                  WHERE p.Reference = @OrigRef
                                    AND RTRIM(LTRIM(p.Id)) = 'MFDR'
                                    AND p.Credit > 0
                                    AND p.Debit = 0
                                    AND p.Quantity = 0
                                    AND p.fMFPWIPQuantity > 0
                                  ORDER BY p.AutoIdx",
                                connection, transaction))
                            {
                                drawCmd.Parameters.AddWithValue("@OrigRef", originalRef);
                                using (var reader = drawCmd.ExecuteReader())
                                {
                                    while (reader.Read())
                                    {
                                        originalDraws.Add(new OriginalWipDrawLine
                                        {
                                            AutoIdx = Convert.ToInt64(reader["AutoIdx"]),
                                            TxDate = Convert.ToDateTime(reader["TxDate"]).Date,
                                            ItemId = Convert.ToInt32(reader["AccountLink"]),
                                            ItemCode = Convert.ToString(reader["ItemCode"]).Trim(),
                                            ItemDescription = Convert.ToString(reader["Description_1"]).Trim(),
                                            Reference2 = Convert.ToString(reader["cReference2"]).Trim(),
                                            CreditAmount = Convert.ToDecimal(reader["Credit"]),
                                            WipQuantity = Convert.ToDecimal(reader["fMFPWIPQuantity"]),
                                            WarehouseId = Convert.ToInt32(reader["WarehouseID"])
                                        });
                                    }
                                }
                            }

                            if (originalDraws.Count == 0)
                                throw new InvalidOperationException("No open MFDR WIP draw lines found for " + originalRef + ".");

                            if (originalDraws.Any(d => d.WarehouseId != warehouse.ID))
                                throw new InvalidOperationException("One or more original MFDR rows are not in warehouse " + warehouse.Code + " (ID " + warehouse.ID + ").");

                            var reversalDate = request.ReversalDate.HasValue && request.ReversalDate.Value != default(DateTime)
                                ? request.ReversalDate.Value.Date
                                : originalDraws[0].TxDate;
                            var originalTotal = originalDraws.Sum(d => d.CreditAmount);

                            // Snapshot stock & WIP balances before posting
                            var beforeQtyOnHand = new Dictionary<int, decimal>();
                            var beforeQtyWip = new Dictionary<int, decimal>();
                            foreach (var line in originalDraws)
                            {
                                var item = InventoryItem.GetByCode(line.ItemCode);
                                if (item == null || item.ID != line.ItemId)
                                    throw new InvalidOperationException("Inventory item mismatch for " + line.ItemCode + ".");
                                var ctx = item.WarehouseContexts[warehouse];
                                if (ctx == null)
                                    throw new InvalidOperationException("Missing warehouse context for " + line.ItemCode + " in " + warehouse.Code + ".");
                                beforeQtyOnHand[line.ItemId] = (decimal)ctx.QtyOnHand;
                                beforeQtyWip[line.ItemId] = QueryItemWipQty(line.ItemId, warehouse.ID, connection, transaction);
                            }

                            // 4. Post exact mirror InventoryTransaction for each original MFDR line
                            var qtyWipProp = typeof(InventoryTransaction).GetProperty("QuantityWIP", BindingFlags.NonPublic | BindingFlags.Instance);
                            var unitSellProp = typeof(InventoryTransaction).GetProperty("UnitSellingPrice", BindingFlags.NonPublic | BindingFlags.Instance);
                            var tranField = typeof(InventoryTransaction).GetField("tran", BindingFlags.NonPublic | BindingFlags.Instance);
                            if (qtyWipProp == null || unitSellProp == null || tranField == null)
                                throw new InvalidOperationException("Sage SDK InventoryTransaction internal fields are unavailable.");

                            var expectedStockAccountIds = new HashSet<int>();
                            foreach (var line in originalDraws)
                            {
                                var item = InventoryItem.GetByCode(line.ItemCode);
                                var ctx = item.WarehouseContexts[warehouse];
                                var group = ctx.Group ?? item.Group;
                                var wipAccount = drawCode.DebitAccount;
                                var stockAccount = group != null && group.StockAccountID > 0 ? group.StockAccount : drawCode.CreditAccount;
                                expectedStockAccountIds.Add(stockAccount.ID);

                                // Use exact current warehouse UnitCost so Increase does not trigger Sage latest-cost revaluation
                                // (Stock Cost Variance) from 3-decimal lineAmount rounding; exact lineAmount is posted via BeforePost/GL hooks.
                                var unitCost = ctx.UnitCost;
                                var lineAmount = line.CreditAmount;
                                var negWipQty = -(double)line.WipQuantity;
                                var desc = string.IsNullOrWhiteSpace(request.Description)
                                    ? ("Reversal " + originalRef + ": " + line.ItemCode)
                                    : request.Description.Trim();
                                if (desc.Length > 50) desc = desc.Substring(0, 50);

                                var tx = new InventoryTransaction
                                {
                                    InventoryItem = item,
                                    Warehouse = warehouse,
                                    TransactionCode = drawCode,
                                    ModID = ModuleID.MFDR,
                                    Operation = InventoryOperation.Increase,
                                    Quantity = 0,
                                    UnitCost = unitCost,
                                    Date = reversalDate,
                                    Reference = reversalRef,
                                    Reference2 = line.Reference2,
                                    Description = desc,
                                    PostToGL = true,
                                    OverrideDebitAccount = wipAccount,
                                    OverrideCreditAccount = stockAccount
                                };

                                qtyWipProp.SetValue(tx, negWipQty, null);
                                unitSellProp.SetValue(tx, unitCost, null);

                                tx.BeforePost += delegate
                                {
                                    var tran = tranField.GetValue(tx);
                                    tran.GetType().GetProperty("Debit").SetValue(tran, new SqlDouble((double)lineAmount), null);
                                    tran.GetType().GetProperty("Credit").SetValue(tran, new SqlDouble(0.0), null);
                                    tran.GetType().GetProperty("JCWIPQuantity").SetValue(tran, new SqlDouble(0.0), null);
                                    tran.GetType().GetProperty("MFPWIPQuantity").SetValue(tran, new SqlDouble(negWipQty), null);
                                };

                                tx.GLDebitPosting += delegate(TransactionBase sender, TransactionBase.GLPostingEventArgs e)
                                {
                                    ApplyReversalGlLeg((GLTransaction)e.GLTransaction, stockAccount.ID, wipAccount.ID, lineAmount, line.ItemCode);
                                };
                                tx.GLCreditPosting += delegate(TransactionBase sender, TransactionBase.GLPostingEventArgs e)
                                {
                                    ApplyReversalGlLeg((GLTransaction)e.GLTransaction, stockAccount.ID, wipAccount.ID, lineAmount, line.ItemCode);
                                };

                                if (!tx.Post())
                                    throw new InvalidOperationException("Sage rejected WIP reversal post for " + line.ItemCode + ".");

                                if (!DatabaseContext.IsTransactionPending || DatabaseContext.DBConnection != connection || DatabaseContext.DBTransaction != transaction)
                                    throw new InvalidOperationException("Sage SQL transaction was lost during WIP reversal for " + line.ItemCode + ".");
                            }

                            // 5. Verify PostST, PostGL, QtyOnHand, and QtyMFPWIP inside the transaction before committing
                            var reversalPostSt = QueryReversalPostSt(reversalRef, connection, transaction);
                            var reversalGlSummary = QueryGlSummary(new[] { reversalRef }, connection, transaction);
                            var combinedGlSummary = QueryGlSummary(new[] { originalRef, reversalRef }, connection, transaction);

                            var stockChecks = new List<object>();
                            var verificationErrors = new List<string>();

                            if (reversalPostSt.Count != originalDraws.Count)
                                verificationErrors.Add("Expected " + originalDraws.Count + " PostST reversal rows, found " + reversalPostSt.Count + ".");

                            var reversalTotalDebit = reversalPostSt.Sum(r => r.Debit);
                            var reversalTotalCredit = reversalPostSt.Sum(r => r.Credit);
                            if (Math.Abs(reversalTotalDebit - originalTotal) > 0.005m || reversalTotalCredit != 0m)
                                verificationErrors.Add("PostST reversal totals mismatch: Debit=" + reversalTotalDebit + ", Credit=" + reversalTotalCredit + ", Expected=" + originalTotal + ".");

                            foreach (var line in originalDraws)
                            {
                                var item = InventoryItem.GetByCode(line.ItemCode);
                                var afterOnHand = (decimal)item.WarehouseContexts[warehouse].QtyOnHand;
                                var afterWip = QueryItemWipQty(line.ItemId, warehouse.ID, connection, transaction);
                                var onHandDelta = afterOnHand - beforeQtyOnHand[line.ItemId];
                                var wipDelta = afterWip - beforeQtyWip[line.ItemId];
                                var stRow = reversalPostSt.FirstOrDefault(r => r.ItemId == line.ItemId);

                                if (Math.Abs(onHandDelta) > 0.000001m)
                                    verificationErrors.Add(line.ItemCode + ": QtyOnHand changed unexpectedly by " + onHandDelta + ".");
                                if (Math.Abs(wipDelta + line.WipQuantity) > 0.000001m)
                                    verificationErrors.Add(line.ItemCode + ": QtyMFPWIP delta was " + wipDelta + ", expected " + (-line.WipQuantity) + ".");
                                if (stRow == null || stRow.Quantity != 0m || Math.Abs(stRow.Debit - line.CreditAmount) > 0.000001m || stRow.Credit != 0m || Math.Abs(stRow.WipQuantity + line.WipQuantity) > 0.000001m)
                                    verificationErrors.Add(line.ItemCode + ": PostST reversal row differs from original draw.");

                                stockChecks.Add(new
                                {
                                    itemCode = line.ItemCode,
                                    warehouse = warehouse.Code,
                                    beforeQtyOnHand = beforeQtyOnHand[line.ItemId],
                                    afterQtyOnHand = afterOnHand,
                                    onHandDelta = onHandDelta,
                                    beforeQtyMfpWip = beforeQtyWip[line.ItemId],
                                    afterQtyMfpWip = afterWip,
                                    wipDelta = wipDelta,
                                    reversedValue = line.CreditAmount
                                });
                            }

                            var wipGlRow = reversalGlSummary.FirstOrDefault(g => g.AccountId == drawCode.DebitAccount.ID);
                            if (wipGlRow == null || wipGlRow.Debit != 0m || Math.Abs(wipGlRow.Credit - originalTotal) > 0.005m)
                                verificationErrors.Add("Reversal WIP GL leg mismatch on account " + drawCode.DebitAccount.ID + ".");

                            var stockGlDebitSum = reversalGlSummary.Where(g => expectedStockAccountIds.Contains(g.AccountId)).Sum(g => g.Debit);
                            var stockGlCreditSum = reversalGlSummary.Where(g => expectedStockAccountIds.Contains(g.AccountId)).Sum(g => g.Credit);
                            if (Math.Abs(stockGlDebitSum - originalTotal) > 0.005m || stockGlCreditSum != 0m)
                                verificationErrors.Add("Reversal Stock GL leg mismatch: Debit=" + stockGlDebitSum + ", Credit=" + stockGlCreditSum + ", Expected=" + originalTotal + ".");

                            foreach (var combined in combinedGlSummary)
                            {
                                if (Math.Abs(combined.Net) > 0.005m)
                                    verificationErrors.Add("Combined GL account " + combined.AccountCode + " (" + combined.AccountId + ") did not net to 0: net=" + combined.Net + ".");
                            }

                            var payload = new
                            {
                                status = verificationErrors.Count > 0
                                    ? "verification-failed-rolled-back"
                                    : (commit ? "posted" : "validated-rolled-back"),
                                environment = SageRuntime.EnvironmentName,
                                companyDatabase = SageRuntime.CompanyDatabase,
                                action = "material-issue-wip-reversal",
                                originalReference = originalRef,
                                processReference = processRef,
                                reversalReference = reversalRef,
                                warehouse = warehouse.Code,
                                warehouseId = warehouse.ID,
                                reversalDate = reversalDate.ToString("yyyy-MM-dd"),
                                lineCount = originalDraws.Count,
                                totalReversedValue = originalTotal,
                                totalWipQtyReleased = originalDraws.Sum(d => d.WipQuantity),
                                verificationPassed = verificationErrors.Count == 0,
                                verificationErrors = verificationErrors.ToArray(),
                                reversalGlSummary = reversalGlSummary.Select(g => new { accountId = g.AccountId, accountCode = g.AccountCode, rowCount = g.RowCount, debit = g.Debit, credit = g.Credit, net = g.Net }).ToArray(),
                                combinedGlSummary = combinedGlSummary.Select(g => new { accountId = g.AccountId, accountCode = g.AccountCode, rowCount = g.RowCount, debit = g.Debit, credit = g.Credit, net = g.Net }).ToArray(),
                                stockChecks = stockChecks.ToArray(),
                                message = verificationErrors.Count > 0
                                    ? "Verification failed; transaction was rolled back with zero changes to Sage."
                                    : (commit
                                        ? "WIP draw reversal posted and verified to $0.00 net WIP in Sage " + SageRuntime.EnvironmentName + "."
                                        : "WIP draw reversal validated to $0.00 net WIP and rolled back cleanly. No changes written to Sage.")
                            };

                            if (verificationErrors.Count > 0)
                            {
                                DatabaseContext.RollbackTran();
                                return Content(HttpStatusCode.BadRequest, payload);
                            }

                            if (commit)
                            {
                                if (!DatabaseContext.CommitTran())
                                    throw new InvalidOperationException("Sage could not commit the WIP reversal transaction.");
                                committed = true;
                            }
                            else
                            {
                                DatabaseContext.RollbackTran();
                            }

                            return Ok(payload);
                        }
                        finally
                        {
                            if (!committed)
                                RollbackPendingSdkTransaction();
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                return Content(HttpStatusCode.BadRequest, new
                {
                    status = "failed",
                    environment = SageRuntime.EnvironmentName,
                    companyDatabase = SageRuntime.CompanyDatabase,
                    action = "material-issue-wip-reversal",
                    originalReference = originalRef,
                    reversalReference = reversalRef,
                    message = ex.Message,
                    exception = ex.GetType().FullName
                });
            }
        }

        private static string ValidateWipReversalRequest(MaterialIssueWipReversalRequest request, bool commit)
        {
            if (request == null) return "A JSON WIP-reversal request is required.";
            if (string.IsNullOrWhiteSpace(request.OriginalReference)) return "OriginalReference is required (e.g. WO-MFP011155).";
            if (string.IsNullOrWhiteSpace(request.ProcessReference)) return "ProcessReference is required (e.g. MFP011155).";
            if (commit && !request.ConfirmPost) return "Posting is blocked. Set confirmPost to true only after validation succeeds.";
            return null;
        }

        private static decimal QueryItemWipQty(int stockId, int whseId, SqlConnection connection, SqlTransaction transaction)
        {
            using (var cmd = new SqlCommand(
                "SELECT COALESCE(SUM(QtyMFPWIP), 0) FROM dbo._etblStockQtys WHERE StockID = @Stock AND WhseID = @Whse",
                connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Stock", stockId);
                cmd.Parameters.AddWithValue("@Whse", whseId);
                return Convert.ToDecimal(cmd.ExecuteScalar());
            }
        }

        private static List<ReversalPostStRow> QueryReversalPostSt(string reference, SqlConnection connection, SqlTransaction transaction)
        {
            var rows = new List<ReversalPostStRow>();
            using (var cmd = new SqlCommand(
                @"SELECT AutoIdx, AccountLink, Quantity, Debit, Credit, fMFPWIPQuantity, WarehouseID
                  FROM dbo.PostST
                  WHERE Reference = @Ref
                  ORDER BY AutoIdx",
                connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Ref", reference);
                using (var reader = cmd.ExecuteReader())
                {
                    while (reader.Read())
                    {
                        rows.Add(new ReversalPostStRow
                        {
                            AutoIdx = Convert.ToInt64(reader["AutoIdx"]),
                            ItemId = Convert.ToInt32(reader["AccountLink"]),
                            Quantity = Convert.ToDecimal(reader["Quantity"]),
                            Debit = Convert.ToDecimal(reader["Debit"]),
                            Credit = Convert.ToDecimal(reader["Credit"]),
                            WipQuantity = Convert.ToDecimal(reader["fMFPWIPQuantity"]),
                            WarehouseId = Convert.ToInt32(reader["WarehouseID"])
                        });
                    }
                }
            }
            return rows;
        }

        private static List<GlSummaryRow> QueryGlSummary(string[] references, SqlConnection connection, SqlTransaction transaction)
        {
            var rows = new List<GlSummaryRow>();
            var paramNames = references.Select((r, i) => "@Ref" + i).ToArray();
            var sql = @"SELECT g.AccountLink, ISNULL(a.Master_Sub_Account, '') AS AccountCode,
                               COUNT(*) AS GlRowCount,
                               ISNULL(SUM(g.Debit), 0) AS TotalDebit,
                               ISNULL(SUM(g.Credit), 0) AS TotalCredit
                        FROM dbo.PostGL g
                        LEFT JOIN dbo.Accounts a ON a.AccountLink = g.AccountLink
                        WHERE g.Reference IN (" + string.Join(", ", paramNames) + @")
                        GROUP BY g.AccountLink, a.Master_Sub_Account
                        ORDER BY g.AccountLink";
            using (var cmd = new SqlCommand(sql, connection, transaction))
            {
                for (int i = 0; i < references.Length; i++)
                    cmd.Parameters.AddWithValue(paramNames[i], references[i]);
                using (var reader = cmd.ExecuteReader())
                {
                    while (reader.Read())
                    {
                        var debit = Convert.ToDecimal(reader["TotalDebit"]);
                        var credit = Convert.ToDecimal(reader["TotalCredit"]);
                        rows.Add(new GlSummaryRow
                        {
                            AccountId = Convert.ToInt32(reader["AccountLink"]),
                            AccountCode = Convert.ToString(reader["AccountCode"]).Trim(),
                            RowCount = Convert.ToInt32(reader["GlRowCount"]),
                            Debit = debit,
                            Credit = credit,
                            Net = debit - credit
                        });
                    }
                }
            }
            return rows;
        }

        private static void ApplyReversalGlLeg(GLTransaction gl, int stockAccountId, int wipAccountId, decimal lineAmount, string itemCode)
        {
            if (gl.Account != null && gl.Account.ID == stockAccountId)
            {
                SetReversalGlAmount(gl, lineAmount, 0m);
            }
            else if (gl.Account != null && gl.Account.ID == wipAccountId)
            {
                SetReversalGlAmount(gl, 0m, lineAmount);
            }
            else
            {
                throw new InvalidOperationException("Unexpected GL account on WIP reversal for " + itemCode + ": " + (gl.Account != null ? gl.Account.ID.ToString() : "null"));
            }
        }

        private static void SetReversalGlAmount(GLTransaction gl, decimal debit, decimal credit)
        {
            gl.Debit = (double)debit;
            gl.Credit = (double)credit;
            var field = typeof(GLTransaction).GetField("tran", BindingFlags.NonPublic | BindingFlags.Instance);
            if (field == null) throw new InvalidOperationException("SDK GL tran field is unavailable.");
            var tran = field.GetValue(gl);
            if (tran == null) throw new InvalidOperationException("SDK GL tran object is unavailable.");
            tran.GetType().GetProperty("Debit").SetValue(tran, new SqlDouble((double)debit), null);
            tran.GetType().GetProperty("Credit").SetValue(tran, new SqlDouble((double)credit), null);
        }

        private sealed class OriginalWipDrawLine
        {
            public long AutoIdx { get; set; }
            public DateTime TxDate { get; set; }
            public int ItemId { get; set; }
            public string ItemCode { get; set; }
            public string ItemDescription { get; set; }
            public string Reference2 { get; set; }
            public decimal CreditAmount { get; set; }
            public decimal WipQuantity { get; set; }
            public int WarehouseId { get; set; }
        }

        private sealed class ReversalPostStRow
        {
            public long AutoIdx { get; set; }
            public int ItemId { get; set; }
            public decimal Quantity { get; set; }
            public decimal Debit { get; set; }
            public decimal Credit { get; set; }
            public decimal WipQuantity { get; set; }
            public int WarehouseId { get; set; }
        }

        private sealed class GlSummaryRow
        {
            public int AccountId { get; set; }
            public string AccountCode { get; set; }
            public int RowCount { get; set; }
            public decimal Debit { get; set; }
            public decimal Credit { get; set; }
            public decimal Net { get; set; }
        }

        private sealed class PreparedIssueLine
        {
            public string ItemCode { get; set; }
            public decimal Quantity { get; set; }
            public double AvailableQuantity { get; set; }
            public double SageAverageUnitCost { get; set; }
            public InventoryTransaction Transaction { get; set; }
        }
    }
}
