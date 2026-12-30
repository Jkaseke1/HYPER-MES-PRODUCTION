using Pastel.Evolution;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Web.Http;

namespace SDK_Test
{
    [RoutePrefix("api/v1/warehouse-transfers")]
    public class WarehouseTransferController : ApiController
    {
        private static readonly ConcurrentDictionary<string, bool> PostedReferences =
            new ConcurrentDictionary<string, bool>(
                StringComparer.OrdinalIgnoreCase);

        private static readonly ConcurrentDictionary<string, string> SavedIbtNumbers =
            new ConcurrentDictionary<string, string>(
                StringComparer.OrdinalIgnoreCase);

        [HttpPost]
        [Route("validate")]
        public IHttpActionResult ValidateTransfer(WarehouseTransferRequest request)
        {
            var error = ValidateRequest(request);

            if (error != null)
                return BadRequest(error);

            try
            {
                ValidateAgainstSage(request);
            }
            catch (Exception initialException)
            {
                try
                {
                    // Validation does not post, so reconnecting and retrying once is safe
                    // when Evolution has discarded its static database context.
                    lock (SdkSession.OperationLock)
                    {
                        SdkSession.Reconnect();
                    }
                    ValidateAgainstSage(request);
                }
                catch (Exception retryException)
                {
                    return Content(HttpStatusCode.BadRequest, new
                    {
                        status = "failed",
                        environment = SageRuntime.EnvironmentName,
                        action = "warehouse-transfer-validation",
                        message = "Sage " + SageRuntime.EnvironmentName + " could not validate this warehouse transfer.",
                        exceptionMessage = retryException.Message,
                        initialExceptionMessage = initialException.Message
                    });
                }
            }

            return Ok(new
            {
                status = "validated",
                environment = SageRuntime.EnvironmentName,
                action = "warehouse-transfer",
                sageConnection = "verified",
                sagePosting = "not performed",
                message = "Validated against Sage " + SageRuntime.EnvironmentName + ". No Sage transfer was created.",
                transfer = TransferSummary(request)
            });
        }

        [HttpPost]
        [Route("post")]
        public IHttpActionResult PostTransfer(WarehouseTransferRequest request)
        {
            var error = ValidateRequest(request);

            if (error != null)
                return BadRequest(error);

            if (!request.ConfirmPost)
            {
                return BadRequest(
                    "Posting is blocked. Set confirmPost to true only after approval.");
            }

            var reference = request.Reference.Trim();
            // One HFIST can contain multiple material lines. Keep the shared
            // Sage reference, but scope the in-flight duplicate guard to the
            // actual item movement so different lines in the same IST can post.
            var postingKey = PostingKey(request, reference);

            if (!PostedReferences.TryAdd(postingKey, true))
                return StatusCode(System.Net.HttpStatusCode.Conflict);

            try
            {
                DateTime postedAtUtc;
                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();
                    var transfer = PrepareTransferWithReconnect(request, reference);
                    transfer.Post();
                    postedAtUtc = DateTime.UtcNow;
                }

                return Ok(new
                {
                    status = "posted",
                    environment = SageRuntime.EnvironmentName,
                    action = "warehouse-transfer",
                    sagePosting = "completed",
                    postedAtUtc = postedAtUtc.ToString("o"),
                    message = "Warehouse transfer posted to Sage " + SageRuntime.EnvironmentName + ".",
                    transfer = TransferSummary(request)
                });
            }
            catch (Exception ex)
            {
                bool removed;
                PostedReferences.TryRemove(postingKey, out removed);

                return Content(HttpStatusCode.InternalServerError, new
                {
                    status = "failed",
                    environment = SageRuntime.EnvironmentName,
                    action = "warehouse-transfer",
                    message = "Sage " + SageRuntime.EnvironmentName + " could not post this warehouse transfer.",
                    exception = ex.GetType().FullName,
                    exceptionMessage = ex.Message
                });
            }
        }

        private static string ValidateRequest(WarehouseTransferRequest request)
        {
            if (request == null)
                return "A JSON warehouse-transfer request is required.";

            if (string.IsNullOrWhiteSpace(request.ItemCode))
                return "ItemCode is required.";

            if (string.IsNullOrWhiteSpace(request.FromWarehouse))
                return "FromWarehouse is required.";

            if (string.IsNullOrWhiteSpace(request.ToWarehouse))
                return "ToWarehouse is required.";

            if (request.FromWarehouse.Trim()
                .Equals(request.ToWarehouse.Trim(),
                    StringComparison.OrdinalIgnoreCase))
            {
                return "FromWarehouse and ToWarehouse must be different.";
            }

            if (request.Quantity <= 0)
                return "Quantity must be greater than zero.";

            if (string.IsNullOrWhiteSpace(request.Reference))
                return "Reference is required.";

            if (request.FromWarehouse.Trim().Equals("RM", StringComparison.OrdinalIgnoreCase)
                && request.ToWarehouse.Trim().Equals("PD", StringComparison.OrdinalIgnoreCase)
                && (!request.TransactionDate.HasValue || request.TransactionDate.Value == DateTime.MinValue))
                return "The RM initiator transaction date is required for RM to PD transfers.";

            return null;
        }

        private static string PostingKey(WarehouseTransferRequest request, string reference)
        {
            return string.Join("|",
                reference.ToUpperInvariant(),
                request.ItemCode.Trim().ToUpperInvariant(),
                request.FromWarehouse.Trim().ToUpperInvariant(),
                request.ToWarehouse.Trim().ToUpperInvariant(),
                request.Quantity.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }

        private static void ValidateAgainstSage(WarehouseTransferRequest request)
        {
            lock (SdkSession.OperationLock)
            {
                SdkSession.EnsureConnected();
                CreateInventoryItemReference(request.ItemCode);
                new Warehouse(request.FromWarehouse.Trim().ToUpperInvariant());
                new Warehouse(request.ToWarehouse.Trim().ToUpperInvariant());
            }
        }

        private static WarehouseTransfer PrepareTransferWithReconnect(WarehouseTransferRequest request, string reference)
        {
            try
            {
                return CreateTransfer(request, reference);
            }
            catch (EvolutionException ex)
            {
                if (!SdkSession.IsRecoverableConnectionError(ex))
                    throw;

                // Object construction only reads Sage master data. Reconnect and retrying
                // here is safe because transfer.Post() has not been reached yet.
                SdkSession.Reconnect();
                return CreateTransfer(request, reference);
            }
        }

        private static WarehouseTransfer CreateTransfer(WarehouseTransferRequest request, string reference)
        {
            // Evolution records the current SDK agent in the audit trail.
            // Use the PlantControl approver when a matching active Sage Agent exists,
            // but keep posting if the optional Sage-agent mapping is absent.
            var sageAgentName = (request.UserName ?? "PlantControl").Trim();
            if (sageAgentName.Length > 50) sageAgentName = sageAgentName.Substring(0, 50);
            try
            {
                var sageAgent = Agent.GetByName(sageAgentName);
                if (sageAgent != null && sageAgent.IsActive)
                    DatabaseContext.CurrentAgent = sageAgent;
                else
                    Console.WriteLine("Sage agent mapping not found for PlantControl user '" + sageAgentName + "'; continuing with the SDK agent.");
            }
            catch (Exception ex)
            {
                Console.WriteLine("Sage agent mapping skipped for PlantControl user '" + sageAgentName + "': " + ex.Message);
            }

            return new WarehouseTransfer
            {
                // Use the lightweight reference form. The string constructor eagerly
                // hydrates the legacy stock-group object; an orphaned group reference
                // can then block an otherwise valid warehouse transfer.
                Account = CreateInventoryItemReference(request.ItemCode),
                FromWarehouse = new Warehouse(request.FromWarehouse.Trim().ToUpperInvariant()),
                ToWarehouse = new Warehouse(request.ToWarehouse.Trim().ToUpperInvariant()),
                Quantity = (double)request.Quantity,
                Date = (request.TransactionDate ?? DateTime.Today).Date,
                Reference = reference,
                Reference2 = request.Reference2 ?? ""
            };
        }

        private static InventoryItem CreateInventoryItemReference(string itemCode)
        {
            var normalizedCode = itemCode.Trim().ToUpperInvariant();
            var item = InventoryItem.GetByCode(normalizedCode);
            if (item == null)
                throw new InvalidOperationException("Sage inventory item was not found: " + normalizedCode);

            return item;
        }

        private static object TransferSummary(WarehouseTransferRequest request)
        {
            return new
            {
                itemCode = request.ItemCode.Trim().ToUpperInvariant(),
                fromWarehouse =
                    request.FromWarehouse.Trim().ToUpperInvariant(),
                toWarehouse =
                    request.ToWarehouse.Trim().ToUpperInvariant(),
                quantity = request.Quantity,
                transactionDate = (request.TransactionDate ?? DateTime.Today).ToString("yyyy-MM-dd"),
                reference = request.Reference.Trim(),
                reference2 = request.Reference2
            };
        }

        // =========================================================================
        // Native Sage 200 Evolution Warehouse IBT (Unprocessed Issue saved in DEB)
        // =========================================================================

        [HttpPost]
        [Route("ibt/validate")]
        public IHttpActionResult ValidateUnprocessedIbt(WarehouseIbtRequest request)
        {
            var error = ValidateIbtRequest(request);
            if (error != null)
                return BadRequest(error);

            try
            {
                ValidateIbtAgainstSage(request);
            }
            catch (Exception initialException)
            {
                try
                {
                    lock (SdkSession.OperationLock)
                    {
                        SdkSession.Reconnect();
                    }
                    ValidateIbtAgainstSage(request);
                }
                catch (Exception retryException)
                {
                    return Content(HttpStatusCode.BadRequest, new
                    {
                        status = "failed",
                        environment = SageRuntime.EnvironmentName,
                        action = "warehouse-ibt-validation",
                        message = "Sage " + SageRuntime.EnvironmentName + " could not validate this Warehouse IBT.",
                        exceptionMessage = retryException.Message,
                        initialExceptionMessage = initialException.Message
                    });
                }
            }

            return Ok(new
            {
                status = "validated",
                environment = SageRuntime.EnvironmentName,
                action = "warehouse-ibt-unprocessed",
                sageConnection = "verified",
                sagePosting = "not performed",
                message = "Validated against Sage " + SageRuntime.EnvironmentName + ". No Sage IBT was created.",
                fromWarehouse = request.FromWarehouse.Trim().ToUpperInvariant(),
                toWarehouse = request.ToWarehouse.Trim().ToUpperInvariant(),
                lineCount = request.Lines.Count
            });
        }

        [HttpPost]
        [Route("ibt/post")]
        public IHttpActionResult SaveUnprocessedIbt(WarehouseIbtRequest request)
        {
            var error = ValidateIbtRequest(request);
            if (error != null)
                return BadRequest(error);

            if (!request.ConfirmPost)
            {
                return BadRequest(
                    "Posting is blocked. Set confirmPost to true only after Finance approval.");
            }

            var idempotencyKey = BuildIbtIdempotencyKey(request);
            if (!SavedIbtNumbers.TryAdd(idempotencyKey, "IN_FLIGHT"))
            {
                string existingNumber;
                if (SavedIbtNumbers.TryGetValue(idempotencyKey, out existingNumber)
                    && !string.Equals(existingNumber, "IN_FLIGHT", StringComparison.Ordinal))
                {
                    return Ok(new
                    {
                        status = "saved",
                        alreadySaved = true,
                        environment = SageRuntime.EnvironmentName,
                        action = "warehouse-ibt-unprocessed",
                        mode = "native_unprocessed_ibt",
                        ibtNumber = existingNumber,
                        ibtStatus = "UnprocessedIssue",
                        message = "Unprocessed IBT " + existingNumber + " was already saved in Sage."
                    });
                }

                return StatusCode(HttpStatusCode.Conflict);
            }

            try
            {
                string savedIbtNumber;
                int savedIbtId;
                string savedStatus;
                int savedGitWhseId;
                int savedVgWhseId;
                int savedDgWhseId;
                DateTime savedAtUtc;
                string fromCode = request.FromWarehouse.Trim().ToUpperInvariant();
                string toCode = request.ToWarehouse.Trim().ToUpperInvariant();

                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();
                    var ibt = PrepareUnprocessedIbtWithReconnect(request, fromCode, toCode);
                    ibt.Save();
                    savedIbtNumber = ibt.Number;
                    savedIbtId = ibt.ID;
                    savedStatus = ibt.Status.ToString();
                    savedGitWhseId = ibt.InTransitWarehouseID;
                    savedVgWhseId = ibt.VarianceWarehouseID;
                    savedDgWhseId = ibt.DamagedWarehouseID;
                    savedAtUtc = DateTime.UtcNow;
                }

                SavedIbtNumbers[idempotencyKey] = savedIbtNumber ?? "SAVED";

                return Ok(new
                {
                    status = "saved",
                    environment = SageRuntime.EnvironmentName,
                    action = "warehouse-ibt-unprocessed",
                    mode = "native_unprocessed_ibt",
                    sagePosting = "unprocessed_ibt_saved",
                    ibtId = savedIbtId,
                    ibtNumber = savedIbtNumber,
                    ibtStatus = savedStatus,
                    fromWarehouse = fromCode,
                    toWarehouse = toCode,
                    inTransitWarehouseId = savedGitWhseId,
                    varianceWarehouseId = savedVgWhseId,
                    damagedWarehouseId = savedDgWhseId,
                    reference1 = (request.Reference1 ?? "").Trim(),
                    reference2 = (request.Reference2 ?? "").Trim(),
                    description = BuildIbtDescription(request, fromCode, toCode),
                    lineCount = request.Lines.Count,
                    savedAtUtc = savedAtUtc.ToString("o"),
                    message = "Saved Unprocessed IBT " + savedIbtNumber + " in Sage " + SageRuntime.EnvironmentName + " (" + fromCode + " -> " + toCode + ")."
                });
            }
            catch (Exception ex)
            {
                string removed;
                SavedIbtNumbers.TryRemove(idempotencyKey, out removed);

                return Content(HttpStatusCode.InternalServerError, new
                {
                    status = "failed",
                    environment = SageRuntime.EnvironmentName,
                    action = "warehouse-ibt-unprocessed",
                    message = "Sage " + SageRuntime.EnvironmentName + " could not save this Unprocessed Warehouse IBT.",
                    exception = ex.GetType().FullName,
                    exceptionMessage = ex.Message
                });
            }
        }

        private static string ValidateIbtRequest(WarehouseIbtRequest request)
        {
            if (request == null)
                return "A JSON warehouse-ibt request is required.";

            if (string.IsNullOrWhiteSpace(request.FromWarehouse))
                return "FromWarehouse is required.";

            if (string.IsNullOrWhiteSpace(request.ToWarehouse))
                return "ToWarehouse is required.";

            if (request.FromWarehouse.Trim().Equals(request.ToWarehouse.Trim(), StringComparison.OrdinalIgnoreCase))
                return "FromWarehouse and ToWarehouse must be different.";

            if (request.Lines == null || request.Lines.Count == 0)
                return "At least one IBT line item is required.";

            for (int i = 0; i < request.Lines.Count; i++)
            {
                var line = request.Lines[i];
                if (line == null || string.IsNullOrWhiteSpace(line.ItemCode))
                    return "Line " + (i + 1) + " is missing ItemCode.";
                if (line.Quantity <= 0)
                    return "Line " + (i + 1) + " (" + line.ItemCode + ") must have Quantity greater than zero.";
            }

            return null;
        }

        private static string BuildIbtIdempotencyKey(WarehouseIbtRequest request)
        {
            if (!string.IsNullOrWhiteSpace(request.IdempotencyKey))
                return "IBT|" + request.IdempotencyKey.Trim().ToUpperInvariant();

            var ref1 = (request.Reference1 ?? "").Trim().ToUpperInvariant();
            var fromCode = request.FromWarehouse.Trim().ToUpperInvariant();
            var toCode = request.ToWarehouse.Trim().ToUpperInvariant();
            var linesSig = string.Join(";", request.Lines.Select(l =>
                l.ItemCode.Trim().ToUpperInvariant() + ":" + l.Quantity.ToString(System.Globalization.CultureInfo.InvariantCulture)));
            return string.Join("|", "IBT", fromCode, toCode, ref1, linesSig);
        }

        private static string BuildIbtDescription(WarehouseIbtRequest request, string fromCode, string toCode)
        {
            var desc = string.IsNullOrWhiteSpace(request.Description)
                ? (fromCode + " TO " + toCode)
                : request.Description.Trim();
            return desc.Length > 40 ? desc.Substring(0, 40) : desc;
        }

        private static void ValidateIbtAgainstSage(WarehouseIbtRequest request)
        {
            string fromCode = request.FromWarehouse.Trim().ToUpperInvariant();
            string toCode = request.ToWarehouse.Trim().ToUpperInvariant();
            string gitCode = string.IsNullOrWhiteSpace(request.InTransitWarehouse) ? "GIT" : request.InTransitWarehouse.Trim().ToUpperInvariant();
            string vgCode = string.IsNullOrWhiteSpace(request.VarianceWarehouse) ? "VG" : request.VarianceWarehouse.Trim().ToUpperInvariant();
            string dgCode = string.IsNullOrWhiteSpace(request.DamagedWarehouse) ? "DG" : request.DamagedWarehouse.Trim().ToUpperInvariant();

            lock (SdkSession.OperationLock)
            {
                SdkSession.EnsureConnected();
                new Warehouse(fromCode);
                new Warehouse(toCode);
                new Warehouse(gitCode);
                new Warehouse(vgCode);
                new Warehouse(dgCode);
                foreach (var line in request.Lines)
                {
                    CreateInventoryItemReference(line.ItemCode);
                }
            }
        }

        private static WarehouseIBT PrepareUnprocessedIbtWithReconnect(
            WarehouseIbtRequest request,
            string fromCode,
            string toCode)
        {
            try
            {
                return CreateUnprocessedIbt(request, fromCode, toCode);
            }
            catch (EvolutionException ex)
            {
                if (!SdkSession.IsRecoverableConnectionError(ex))
                    throw;

                SdkSession.Reconnect();
                return CreateUnprocessedIbt(request, fromCode, toCode);
            }
        }

        private static WarehouseIBT CreateUnprocessedIbt(
            WarehouseIbtRequest request,
            string fromCode,
            string toCode)
        {
            var sageAgentName = (request.UserName ?? "PlantControl").Trim();
            if (sageAgentName.Length > 50) sageAgentName = sageAgentName.Substring(0, 50);
            try
            {
                var sageAgent = Agent.GetByName(sageAgentName);
                if (sageAgent != null && sageAgent.IsActive)
                    DatabaseContext.CurrentAgent = sageAgent;
            }
            catch (Exception ex)
            {
                Console.WriteLine("Sage agent mapping skipped for IBT user '" + sageAgentName + "': " + ex.Message);
            }

            var whFrom = new Warehouse(fromCode);
            var whTo = new Warehouse(toCode);

            var txDate = (request.TransactionDate ?? DateTime.Today).Date;
            var ref1 = (request.Reference1 ?? "").Trim();
            if (ref1.Length > 50) ref1 = ref1.Substring(0, 50);
            var ref2 = (request.Reference2 ?? "").Trim();
            if (ref2.Length > 50) ref2 = ref2.Substring(0, 50);

            // Sage Evolution automatically populates InTransitWarehouseID (GIT=14),
            // VarianceWarehouseID (VG=15), DamagedWarehouseID (DG=16), and saves
            // with Status = UnprocessedIssue (0) / Action = Saved (0) on ibt.Save().
            var ibt = new WarehouseIBT
            {
                WarehouseFrom = whFrom,
                WarehouseTo = whTo,
                Description = BuildIbtDescription(request, fromCode, toCode),
                Reference1 = ref1,
                Reference2 = ref2,
                IssuedDate = txDate,
                ReceivedDate = txDate
            };

            foreach (var reqLine in request.Lines)
            {
                var invItem = CreateInventoryItemReference(reqLine.ItemCode);
                var lineRef = string.IsNullOrWhiteSpace(reqLine.Reference) ? ref1 : reqLine.Reference.Trim();
                if (lineRef.Length > 50) lineRef = lineRef.Substring(0, 50);

                var lineDesc = string.IsNullOrWhiteSpace(reqLine.Description)
                    ? (invItem.Description ?? reqLine.ItemCode.Trim())
                    : reqLine.Description.Trim();
                if (lineDesc.Length > 40) lineDesc = lineDesc.Substring(0, 40);

                var ibtLine = new WarehouseIBTLine
                {
                    InventoryItem = invItem,
                    QuantityIssued = (double)reqLine.Quantity,
                    Reference = lineRef,
                    Description = lineDesc
                };
                ibt.Detail.Add(ibtLine);
            }

            return ibt;
        }
    }
}
