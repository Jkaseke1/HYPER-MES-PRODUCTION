using Pastel.Evolution;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Web.Http;

namespace SDK_Test
{
    // Bridge-only Sage CRM endpoints: read-only customer master lookup plus
    // idempotent Unprocessed Quotation logging (DocType = 4, DocState = 2).
    // Quotations are NEVER converted to orders/invoices and cause zero stock/GL movement.
    [RoutePrefix("api/v1/crm")]
    public class CrmCustomerController : ApiController
    {
        private const int MaximumPageSize = 500;
        private const string FallbackWalkInAccount = "GRA0001";
        private const string DefaultWarehouseCode = "DEB";
        private const string ServiceItemCode = "Service Item";
        private const int VatOutputTaxRateId = 8;      // 515 - Taxable Output (15.5%)
        private const int ZeroOutputTaxRateId = 1;     // 02  - Output Tax (0%)

        private static readonly ConcurrentDictionary<string, bool> InFlightQuotes =
            new ConcurrentDictionary<string, bool>(StringComparer.OrdinalIgnoreCase);

        [HttpGet]
        [Route("customers")]
        public IHttpActionResult GetCustomers([FromUri] int page = 1, [FromUri] int pageSize = 250, [FromUri] DateTime? changedSince = null)
        {
            if (page < 1) return BadRequest("page must be at least 1.");
            if (pageSize < 1 || pageSize > MaximumPageSize)
                return BadRequest("pageSize must be between 1 and " + MaximumPageSize + ".");

            try
            {
                var customers = new List<object>();
                var offset = (page - 1) * pageSize;
                var connectionString = GetReadOnlyConnectionString();

                using (var connection = new SqlConnection(connectionString))
                using (var command = connection.CreateCommand())
                {
                    command.CommandTimeout = 60;
                    command.CommandText = @"
SELECT c.DCLink, LTRIM(RTRIM(c.Account)) Account, LTRIM(RTRIM(c.Name)) Name,
       LTRIM(RTRIM(c.Contact_Person)) ContactPerson, LTRIM(RTRIM(c.EMail)) Email,
       LTRIM(RTRIM(c.Telephone)) Telephone, LTRIM(RTRIM(c.Physical1)) Physical1,
       LTRIM(RTRIM(c.Physical2)) Physical2, LTRIM(RTRIM(c.Physical3)) Physical3,
       LTRIM(RTRIM(c.Physical4)) Physical4, LTRIM(RTRIM(c.Physical5)) Physical5,
       LTRIM(RTRIM(c.Post1)) Post1, LTRIM(RTRIM(c.Post2)) Post2,
       LTRIM(RTRIM(c.Post3)) Post3, LTRIM(RTRIM(c.Post4)) Post4, LTRIM(RTRIM(c.Post5)) Post5,
       CAST(NULL AS varchar(150)) GroupDescription, CAST(NULL AS varchar(150)) AreaDescription,
       CAST(NULL AS varchar(20)) CurrencyCode, CONVERT(varchar(30), c.AccountTerms) AccountTerms,
       LTRIM(RTRIM(c.Tax_Number)) TaxNumber, LTRIM(RTRIM(c.Registration)) Registration,
       CAST(NULL AS varchar(20)) RepCode, CAST(NULL AS varchar(150)) RepName,
       c.Credit_Limit CreditLimit, c.DCBalance AccountBalance, COALESCE(c.On_Hold, 0) OnHold,
       COALESCE(c.CashDebtor, 0) CashDebtor, COALESCE(c.bCODAccount, 0) CashOnDelivery,
       COALESCE(c.bInsuranceCustomer, 0) InsuranceCustomer, c.Client_dModifiedDate ModifiedAt
FROM dbo.Client c
WHERE c.DCLink IS NOT NULL AND LTRIM(RTRIM(c.Account)) <> ''
  AND (@changedSince IS NULL OR c.Client_dModifiedDate >= @changedSince)
ORDER BY c.Account, c.DCLink
OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;";
                    command.Parameters.Add("@changedSince", SqlDbType.DateTime).Value = (object)changedSince ?? DBNull.Value;
                    command.Parameters.Add("@offset", SqlDbType.Int).Value = offset;
                    command.Parameters.Add("@pageSize", SqlDbType.Int).Value = pageSize;
                    connection.Open();
                    using (var reader = command.ExecuteReader())
                    {
                        while (reader.Read())
                        {
                            customers.Add(new {
                                sageCustomerId = Value(reader, "DCLink"), account = Value(reader, "Account"), name = Value(reader, "Name"),
                                contactPerson = Value(reader, "ContactPerson"), email = Value(reader, "Email"), telephone = Value(reader, "Telephone"),
                                physical = new[] { Value(reader, "Physical1"), Value(reader, "Physical2"), Value(reader, "Physical3"), Value(reader, "Physical4"), Value(reader, "Physical5") },
                                postal = new[] { Value(reader, "Post1"), Value(reader, "Post2"), Value(reader, "Post3"), Value(reader, "Post4"), Value(reader, "Post5") },
                                groupDescription = Value(reader, "GroupDescription"), areaDescription = Value(reader, "AreaDescription"),
                                currencyCode = Value(reader, "CurrencyCode"), accountTerms = Value(reader, "AccountTerms"), taxNumber = Value(reader, "TaxNumber"),
                                registration = Value(reader, "Registration"), repCode = Value(reader, "RepCode"), repName = Value(reader, "RepName"),
                                creditLimit = Value(reader, "CreditLimit"), accountBalance = Value(reader, "AccountBalance"), onHold = Value(reader, "OnHold"),
                                cashDebtor = Value(reader, "CashDebtor"), cashOnDelivery = Value(reader, "CashOnDelivery"), insuranceCustomer = Value(reader, "InsuranceCustomer"), modifiedAt = Value(reader, "ModifiedAt")
                            });
                        }
                    }
                }
                return Ok(new { status = "ok", environment = SageRuntime.EnvironmentName, companyDatabase = SageRuntime.CompanyDatabase, page, pageSize, count = customers.Count, hasMore = customers.Count == pageSize, customers, readAtUtc = DateTime.UtcNow });
            }
            catch (Exception)
            {
                return Content(HttpStatusCode.InternalServerError, new { status = "failed", message = "Sage CRM customer lookup failed." });
            }
        }

        [HttpPost]
        [Route("quotations/validate")]
        public IHttpActionResult ValidateQuotation(CrmQuotationRequest request)
        {
            return ExecuteQuotation(request, false);
        }

        [HttpPost]
        [Route("quotations/post")]
        public IHttpActionResult PostQuotation(CrmQuotationRequest request)
        {
            if (request == null || !request.ConfirmPost)
                return BadRequest("Posting is blocked. Set confirmPost to true only after approval.");

            var quoteNo = (request.QuoteNumber ?? "").Trim();
            if (!InFlightQuotes.TryAdd(quoteNo, true))
                return StatusCode(HttpStatusCode.Conflict);

            try
            {
                return ExecuteQuotation(request, true);
            }
            finally
            {
                bool removed;
                InFlightQuotes.TryRemove(quoteNo, out removed);
            }
        }

        private IHttpActionResult ExecuteQuotation(CrmQuotationRequest request, bool commit)
        {
            var validationError = ValidateQuotationRequest(request);
            if (validationError != null)
                return BadRequest(validationError);

            var quoteNumber = request.QuoteNumber.Trim();
            try
            {
                lock (SdkSession.OperationLock)
                {
                    SdkSession.EnsureConnected();

                    try
                    {
                        return RunQuotationInTransaction(request, quoteNumber, commit);
                    }
                    catch (EvolutionException ex) when (!commit && SdkSession.IsRecoverableConnectionError(ex))
                    {
                        RollbackPendingQuoteTransaction();
                        SdkSession.Reconnect();
                        return RunQuotationInTransaction(request, quoteNumber, false);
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
                    action = "crm-quotation-save",
                    quoteNumber = quoteNumber,
                    message = ex.Message,
                    exception = ex.GetType().FullName
                });
            }
        }

        private IHttpActionResult RunQuotationInTransaction(CrmQuotationRequest request, string quoteNumber, bool commit)
        {
            if (DatabaseContext.IsTransactionPending)
                throw new InvalidOperationException("A Sage SQL transaction is already pending.");

            if (!DatabaseContext.BeginTran())
                throw new InvalidOperationException("Sage could not start the quotation transaction.");

            var committed = false;
            try
            {
                var connection = DatabaseContext.DBConnection;
                var transaction = DatabaseContext.DBTransaction;
                if (connection == null || transaction == null)
                    throw new InvalidOperationException("Sage SQL transaction connection is unavailable.");

                // 1. Verify active Sage company database
                using (var dbCmd = new SqlCommand("SELECT DB_NAME()", connection, transaction))
                {
                    var dbName = Convert.ToString(dbCmd.ExecuteScalar());
                    if (!string.Equals(dbName, SageRuntime.CompanyDatabase, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Connected Sage database (" + dbName + ") does not match configured company (" + SageRuntime.CompanyDatabase + ").");
                }

                // 2. Per-quote advisory lock to prevent concurrent duplicate inserts
                using (var lockCmd = new SqlCommand(
                    "DECLARE @r int; EXEC @r = sys.sp_getapplock @Resource=@Resource, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000; SELECT @r;",
                    connection, transaction))
                {
                    lockCmd.Parameters.AddWithValue("@Resource", "HyperMesCrmQuote:" + quoteNumber);
                    if (Convert.ToInt32(lockCmd.ExecuteScalar()) < 0)
                        throw new InvalidOperationException("Quotation " + quoteNumber + " is already being synced to Sage.");
                }

                // 3. Idempotency check: never create a duplicate quote for the same ExtOrderNum
                var existing = FindExistingQuotation(quoteNumber, connection, transaction);
                if (existing != null)
                {
                    DatabaseContext.RollbackTran();
                    return Ok(new
                    {
                        status = "already-exists",
                        environment = SageRuntime.EnvironmentName,
                        companyDatabase = SageRuntime.CompanyDatabase,
                        action = "crm-quotation-save",
                        quoteNumber = quoteNumber,
                        sageQuoteId = existing.AutoIndex,
                        sageQuoteNumber = existing.InvNumber,
                        docType = existing.DocType,
                        docState = existing.DocState,
                        invTotExcl = existing.InvTotExcl,
                        invTotTax = existing.InvTotTax,
                        invTotIncl = existing.InvTotIncl,
                        message = "Quotation " + quoteNumber + " already exists in Sage as " + existing.InvNumber + "."
                    });
                }

                // 4. Resolve Sage Customer (sanitize suffixes like " (USD)", fall back cleanly to GRA0001)
                var requestedAccount = SanitizeAccountCode(request.AccountCode);
                int customerLink;
                string resolvedAccount;
                bool customerFallbackUsed;
                ResolveCustomer(requestedAccount, connection, transaction, out customerLink, out resolvedAccount, out customerFallbackUsed);

                // 5. Resolve Currency (USD = home currency, ForeignCurrencyID = 0)
                var currencyCode = (request.Currency ?? "USD").Trim().ToUpperInvariant();
                var isForeignCurrency = !string.IsNullOrWhiteSpace(currencyCode) && !string.Equals(currencyCode, "USD", StringComparison.OrdinalIgnoreCase);
                int foreignCurrencyLink = 0;
                double exchangeRate = 1.0;
                if (isForeignCurrency)
                {
                    foreignCurrencyLink = LookupCurrencyLink(currencyCode, connection, transaction);
                    if (foreignCurrencyLink <= 0)
                        throw new InvalidOperationException("Currency '" + currencyCode + "' was not found in Sage dbo.Currency.");
                    exchangeRate = request.ExchangeRate > 0 ? request.ExchangeRate : 1.0;
                }

                // 6. Resolve default warehouse (default DEB)
                var requestedWarehouse = string.IsNullOrWhiteSpace(request.WarehouseCode)
                    ? DefaultWarehouseCode
                    : request.WarehouseCode.Trim().ToUpperInvariant();
                var defaultWarehouse = ResolveWarehouse(requestedWarehouse, connection, transaction);

                // 7. Build Pastel.Evolution.SalesOrderQuotation (STRICTLY Quote — never Invoice/Process)
                // SalesOrderQuotation initializes State = DocumentState.Quote automatically (State setter is non-public);
                // we also strictly verify DocType = 4 & DocState = 2 in dbo.InvNum right after Save().
                var quote = new SalesOrderQuotation();
                quote.Customer = new Customer(customerLink);
                quote.TaxMode = TaxMode.Inclusive;
                quote.ExternalOrderNo = Truncate(quoteNumber, 50);
                quote.OrderNo = Truncate(string.IsNullOrWhiteSpace(request.OrderReference) ? quoteNumber : request.OrderReference.Trim(), 50);
                quote.Description = Truncate("PC Quote " + quoteNumber, 40);

                DateTime quoteDate;
                quote.OrderDate = TryParseDate(request.QuoteDate, out quoteDate) ? quoteDate : DateTime.Today;
                DateTime dueDate;
                quote.DueDate = TryParseDate(request.ValidUntil, out dueDate) ? dueDate : quote.OrderDate.AddDays(7);
                quote.InvoiceDate = quote.OrderDate;

                // OrderBase.Currency setter is non-public in Evolution SDK — currency comes from the Sage customer account.
                var useForeignPrice = false;
                if (isForeignCurrency)
                {
                    if (quote.Currency == null || quote.Currency.ID != foreignCurrencyLink)
                    {
                        throw new InvalidOperationException(
                            "Currency '" + currencyCode + "' requires a " + currencyCode + "-configured Sage customer account. " +
                            "Customer '" + resolvedAccount + "' is not configured for '" + currencyCode + "'.");
                    }
                    quote.ExchangeRate = exchangeRate;
                    useForeignPrice = true;
                }

                if (!string.IsNullOrWhiteSpace(request.CustomerVatNumber))
                    quote.TaxNumber = Truncate(request.CustomerVatNumber.Trim(), 50);

                // Stamp real customer identity on addresses so Finance sees walk-in buyer inside Sage
                var customerName = (request.CustomerName ?? "").Trim();
                var customerPhone = (request.CustomerPhone ?? "").Trim();
                var shipTo = string.IsNullOrWhiteSpace(request.ShipTo) ? customerName : request.ShipTo.Trim();
                var bpNumber = (request.CustomerBpNumber ?? "").Trim();
                var repName = (request.RepName ?? "").Trim();

                if (quote.InvoiceTo == null) quote.InvoiceTo = new Address();
                quote.InvoiceTo.Line1 = Truncate(customerName, 40);
                quote.InvoiceTo.Line2 = Truncate(string.IsNullOrWhiteSpace(customerPhone) ? "" : ("Tel: " + customerPhone), 40);
                quote.InvoiceTo.Line3 = Truncate(string.IsNullOrWhiteSpace(bpNumber) ? "" : ("TIN/BP: " + bpNumber), 40);
                quote.InvoiceTo.Line4 = Truncate(string.IsNullOrWhiteSpace(request.CustomerVatNumber) ? "" : ("VAT: " + request.CustomerVatNumber.Trim()), 40);

                if (quote.DeliverTo == null) quote.DeliverTo = new Address();
                quote.DeliverTo.Line1 = Truncate(shipTo, 40);
                quote.DeliverTo.Line2 = Truncate(string.IsNullOrWhiteSpace(customerPhone) ? "" : ("Tel: " + customerPhone), 40);

                quote.MessageLine1 = Truncate("PlantControl Quote: " + quoteNumber + (string.IsNullOrWhiteSpace(repName) ? "" : (" | Rep: " + repName)), 255);
                var noteParts = new List<string>();
                if (customerFallbackUsed && !string.IsNullOrWhiteSpace(requestedAccount))
                    noteParts.Add("Requested Acct: " + requestedAccount);
                if (!string.IsNullOrWhiteSpace(customerName))
                    noteParts.Add("Customer: " + customerName);
                if (!string.IsNullOrWhiteSpace(request.Notes))
                    noteParts.Add(request.Notes.Trim());
                quote.MessageLine2 = Truncate(string.Join(" | ", noteParts), 255);
                quote.MessageLine3 = Truncate("QUOTATION ONLY - NOT A TAX INVOICE", 255);

                // 8. Add lines (CUSTOM / ITEM / uncatalogued SKUs map cleanly to Sage Service Item)
                var lineSummaries = new List<object>();
                var customLineCount = 0;
                var poaLineCount = 0;
                InventoryItem serviceItem = null;

                foreach (var reqLine in request.Lines)
                {
                    if (reqLine == null || reqLine.Quantity <= 0) continue;

                    var rawCode = (reqLine.ItemCode ?? "").Trim();
                    var upperCode = rawCode.ToUpperInvariant();
                    var isExplicitCustom = reqLine.IsCustom
                        || string.IsNullOrWhiteSpace(rawCode)
                        || upperCode == "CUSTOM"
                        || upperCode == "ITEM";

                    InventoryItem sageItem = null;
                    var mappedToServiceItem = false;
                    if (!isExplicitCustom)
                    {
                        var foundCode = LookupActiveInventoryItemCode(rawCode, connection, transaction);
                        if (!string.IsNullOrWhiteSpace(foundCode))
                            sageItem = InventoryItem.GetByCode(foundCode);
                    }

                    if (sageItem == null)
                    {
                        if (serviceItem == null)
                        {
                            var foundServiceCode = LookupActiveInventoryItemCode(ServiceItemCode, connection, transaction);
                            if (string.IsNullOrWhiteSpace(foundServiceCode))
                                throw new InvalidOperationException("Fallback Sage item '" + ServiceItemCode + "' was not found in dbo.StkItem.");
                            serviceItem = InventoryItem.GetByCode(foundServiceCode);
                        }
                        sageItem = serviceItem;
                        mappedToServiceItem = true;
                        customLineCount++;
                    }

                    var unitPrice = reqLine.UnitPrice >= 0 ? reqLine.UnitPrice : 0.0;
                    var isPoa = unitPrice <= 0.000001;
                    if (isPoa) poaLineCount++;

                    var desc = string.IsNullOrWhiteSpace(reqLine.Description)
                        ? (sageItem.Description ?? rawCode)
                        : reqLine.Description.Trim();
                    if (mappedToServiceItem && !string.IsNullOrWhiteSpace(rawCode) && upperCode != "CUSTOM" && upperCode != "ITEM")
                        desc = rawCode + " - " + desc;
                    desc = Truncate(desc, 255);

                    var detail = new OrderDetail();
                    detail.InventoryItem = sageItem;
                    detail.Warehouse = defaultWarehouse;
                    detail.Description = desc;
                    detail.Quantity = reqLine.Quantity;
                    detail.TaxMode = TaxMode.Inclusive;
                    detail.TaxType = new TaxRate(reqLine.VatPct > 0 ? VatOutputTaxRateId : ZeroOutputTaxRateId);

                    if (useForeignPrice)
                        detail.UnitSellingPriceForeign = unitPrice;
                    else
                        detail.UnitSellingPrice = unitPrice;

                    var discPct = Math.Max(0.0, Math.Min(100.0, reqLine.DiscountPct));
                    if (discPct > 0)
                        detail.DiscountPercent = discPct;

                    var lineNotes = new List<string>();
                    if (mappedToServiceItem) lineNotes.Add("Non-system item (" + (string.IsNullOrWhiteSpace(rawCode) ? "CUSTOM" : rawCode) + ")");
                    if (isPoa) lineNotes.Add("POA - Finance to confirm price");
                    if (lineNotes.Count > 0)
                        detail.Note = Truncate(string.Join(" | ", lineNotes), 255);

                    quote.Detail.Add(detail);

                    lineSummaries.Add(new
                    {
                        requestedCode = rawCode,
                        sageItemCode = sageItem.Code,
                        mappedToServiceItem = mappedToServiceItem,
                        description = desc,
                        quantity = reqLine.Quantity,
                        unitPrice = unitPrice,
                        discountPct = discPct,
                        vatPct = reqLine.VatPct,
                        taxRateId = reqLine.VatPct > 0 ? VatOutputTaxRateId : ZeroOutputTaxRateId,
                        isPoa = isPoa
                    });
                }

                if (quote.Detail.Count == 0)
                    throw new InvalidOperationException("Quotation " + quoteNumber + " has no valid positive-quantity lines.");

                // 9. Save as Unprocessed Quotation ONLY
                quote.Save();

                // 10. Read back & strictly verify DocType = 4 (SalesOrderQuotation) and DocState = 2 (Quote)
                var savedId = Convert.ToInt64(quote.ID);
                var savedDoc = FindQuotationById(savedId, connection, transaction);
                if (savedDoc == null)
                    throw new InvalidOperationException("Sage did not persist quotation " + quoteNumber + " inside dbo.InvNum.");

                if (savedDoc.DocType != 4 || savedDoc.DocState != 2)
                    throw new InvalidOperationException("Safety check failed: expected DocType=4/DocState=2 (Quotation), got DocType=" + savedDoc.DocType + "/DocState=" + savedDoc.DocState + ". Rolling back.");

                var responsePayload = new
                {
                    status = commit ? "posted" : "validated-rolled-back",
                    environment = SageRuntime.EnvironmentName,
                    companyDatabase = SageRuntime.CompanyDatabase,
                    action = "crm-quotation-save",
                    quoteNumber = quoteNumber,
                    sageQuoteId = savedDoc.AutoIndex,
                    sageQuoteNumber = savedDoc.InvNumber,
                    docType = savedDoc.DocType,
                    docState = savedDoc.DocState,
                    customerAccount = resolvedAccount,
                    requestedAccount = requestedAccount,
                    customerFallbackUsed = customerFallbackUsed,
                    warehouse = defaultWarehouse.Code,
                    currency = currencyCode,
                    isForeignCurrency = isForeignCurrency,
                    exchangeRate = exchangeRate,
                    invTotExcl = savedDoc.InvTotExcl,
                    invTotTax = savedDoc.InvTotTax,
                    invTotIncl = savedDoc.InvTotIncl,
                    lineCount = lineSummaries.Count,
                    customLineCount = customLineCount,
                    poaLineCount = poaLineCount,
                    lines = lineSummaries,
                    sagePosting = commit ? "saved-as-quotation" : "rolled-back-dry-run",
                    message = commit
                        ? ("Quotation " + quoteNumber + " saved in Sage as unprocessed quote " + savedDoc.InvNumber + " (no stock or GL impact).")
                        : ("Quotation " + quoteNumber + " validated as Sage quote " + savedDoc.InvNumber + " and rolled back cleanly. Zero changes written to Sage.")
                };

                if (commit)
                {
                    if (!DatabaseContext.CommitTran())
                        throw new InvalidOperationException("Sage could not commit quotation " + quoteNumber + ".");
                    committed = true;
                }
                else
                {
                    DatabaseContext.RollbackTran();
                }

                return Ok(responsePayload);
            }
            finally
            {
                if (!committed)
                    RollbackPendingQuoteTransaction();
            }
        }

        private static string ValidateQuotationRequest(CrmQuotationRequest request)
        {
            if (request == null) return "A JSON quotation request is required.";
            if (string.IsNullOrWhiteSpace(request.QuoteNumber)) return "quoteNumber is required.";
            if (request.Lines == null || request.Lines.Count == 0) return "At least one quotation line is required.";
            if (!request.Lines.Any(l => l != null && l.Quantity > 0)) return "At least one line must have quantity greater than 0.";
            return null;
        }

        private static void RollbackPendingQuoteTransaction()
        {
            try
            {
                if (DatabaseContext.IsTransactionPending)
                    DatabaseContext.RollbackTran();
            }
            catch
            {
                // Ignore secondary rollback errors
            }
        }

        private static string SanitizeAccountCode(string raw)
        {
            var code = (raw ?? "").Trim();
            var parenIdx = code.IndexOf('(');
            if (parenIdx > 0) code = code.Substring(0, parenIdx).Trim();
            return code.ToUpperInvariant();
        }

        private static void ResolveCustomer(string requestedAccount, SqlConnection connection, SqlTransaction transaction, out int customerLink, out string resolvedAccount, out bool fallbackUsed)
        {
            customerLink = 0;
            resolvedAccount = "";
            fallbackUsed = false;

            if (!string.IsNullOrWhiteSpace(requestedAccount))
            {
                using (var cmd = new SqlCommand("SELECT TOP 1 DCLink, LTRIM(RTRIM(Account)) AS Account FROM dbo.Client WHERE UPPER(LTRIM(RTRIM(Account))) = @Acc", connection, transaction))
                {
                    cmd.Parameters.AddWithValue("@Acc", requestedAccount);
                    using (var r = cmd.ExecuteReader())
                    {
                        if (r.Read())
                        {
                            customerLink = Convert.ToInt32(r["DCLink"]);
                            resolvedAccount = Convert.ToString(r["Account"]).Trim();
                            return;
                        }
                    }
                }
            }

            using (var cmd = new SqlCommand("SELECT TOP 1 DCLink, LTRIM(RTRIM(Account)) AS Account FROM dbo.Client WHERE UPPER(LTRIM(RTRIM(Account))) = @Acc", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Acc", FallbackWalkInAccount);
                using (var r = cmd.ExecuteReader())
                {
                    if (r.Read())
                    {
                        customerLink = Convert.ToInt32(r["DCLink"]);
                        resolvedAccount = Convert.ToString(r["Account"]).Trim();
                        fallbackUsed = !string.Equals(requestedAccount, FallbackWalkInAccount, StringComparison.OrdinalIgnoreCase);
                        return;
                    }
                }
            }

            throw new InvalidOperationException("Neither customer '" + requestedAccount + "' nor fallback walk-in '" + FallbackWalkInAccount + "' exists in Sage dbo.Client.");
        }

        private static int LookupCurrencyLink(string currencyCode, SqlConnection connection, SqlTransaction transaction)
        {
            using (var cmd = new SqlCommand("SELECT TOP 1 CurrencyLink FROM dbo.Currency WHERE UPPER(LTRIM(RTRIM(CurrencyCode))) = @Code", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Code", currencyCode);
                var obj = cmd.ExecuteScalar();
                return obj == null || obj == DBNull.Value ? 0 : Convert.ToInt32(obj);
            }
        }

        private static string LookupActiveInventoryItemCode(string itemCode, SqlConnection connection, SqlTransaction transaction)
        {
            var code = (itemCode ?? "").Trim();
            if (code.Length == 0) return null;
            using (var cmd = new SqlCommand("SELECT TOP 1 LTRIM(RTRIM(Code)) AS Code FROM dbo.StkItem WHERE UPPER(LTRIM(RTRIM(Code))) = @Code AND COALESCE(ItemActive, 1) = 1", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Code", code.ToUpperInvariant());
                var obj = cmd.ExecuteScalar();
                return obj == null || obj == DBNull.Value ? null : Convert.ToString(obj).Trim();
            }
        }

        private static Warehouse ResolveWarehouse(string warehouseCode, SqlConnection connection, SqlTransaction transaction)
        {
            using (var cmd = new SqlCommand("SELECT TOP 1 LTRIM(RTRIM(Code)) AS Code FROM dbo.WhseMst WHERE UPPER(LTRIM(RTRIM(Code))) = @Code", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@Code", warehouseCode);
                var obj = cmd.ExecuteScalar();
                if (obj != null && obj != DBNull.Value)
                    return new Warehouse(Convert.ToString(obj).Trim());
            }
            return new Warehouse(DefaultWarehouseCode);
        }

        private static ExistingQuotationRow FindExistingQuotation(string extOrderNum, SqlConnection connection, SqlTransaction transaction)
        {
            using (var cmd = new SqlCommand(
                @"SELECT TOP 1 AutoIndex, DocType, DocState, LTRIM(RTRIM(ISNULL(InvNumber, ''))) AS InvNumber,
                         ISNULL(InvTotExcl, 0) AS InvTotExcl, ISNULL(InvTotTax, 0) AS InvTotTax, ISNULL(InvTotIncl, 0) AS InvTotIncl
                  FROM dbo.InvNum
                  WHERE DocType = 4 AND LTRIM(RTRIM(ISNULL(ExtOrderNum, ''))) = @ExtOrderNum
                  ORDER BY AutoIndex DESC", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@ExtOrderNum", extOrderNum);
                using (var r = cmd.ExecuteReader())
                {
                    if (!r.Read()) return null;
                    return ReadQuotationRow(r);
                }
            }
        }

        private static ExistingQuotationRow FindQuotationById(long autoIndex, SqlConnection connection, SqlTransaction transaction)
        {
            using (var cmd = new SqlCommand(
                @"SELECT TOP 1 AutoIndex, DocType, DocState, LTRIM(RTRIM(ISNULL(InvNumber, ''))) AS InvNumber,
                         ISNULL(InvTotExcl, 0) AS InvTotExcl, ISNULL(InvTotTax, 0) AS InvTotTax, ISNULL(InvTotIncl, 0) AS InvTotIncl
                  FROM dbo.InvNum
                  WHERE AutoIndex = @AutoIndex", connection, transaction))
            {
                cmd.Parameters.AddWithValue("@AutoIndex", autoIndex);
                using (var r = cmd.ExecuteReader())
                {
                    if (!r.Read()) return null;
                    return ReadQuotationRow(r);
                }
            }
        }

        private static ExistingQuotationRow ReadQuotationRow(IDataRecord r)
        {
            return new ExistingQuotationRow
            {
                AutoIndex = Convert.ToInt64(r["AutoIndex"]),
                DocType = Convert.ToInt32(r["DocType"]),
                DocState = Convert.ToInt32(r["DocState"]),
                InvNumber = Convert.ToString(r["InvNumber"]).Trim(),
                InvTotExcl = Convert.ToDecimal(r["InvTotExcl"]),
                InvTotTax = Convert.ToDecimal(r["InvTotTax"]),
                InvTotIncl = Convert.ToDecimal(r["InvTotIncl"])
            };
        }

        private static bool TryParseDate(string raw, out DateTime parsed)
        {
            parsed = DateTime.Today;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            return DateTime.TryParseExact(raw.Trim().Substring(0, Math.Min(10, raw.Trim().Length)), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out parsed)
                || DateTime.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.None, out parsed);
        }

        private static string Truncate(string value, int maxLength)
        {
            if (string.IsNullOrEmpty(value)) return "";
            var trimmed = value.Trim();
            return trimmed.Length <= maxLength ? trimmed : trimmed.Substring(0, maxLength);
        }

        private sealed class ExistingQuotationRow
        {
            public long AutoIndex { get; set; }
            public int DocType { get; set; }
            public int DocState { get; set; }
            public string InvNumber { get; set; }
            public decimal InvTotExcl { get; set; }
            public decimal InvTotTax { get; set; }
            public decimal InvTotIncl { get; set; }
        }

        private static object Value(IDataRecord record, string column)
        {
            var ordinal = record.GetOrdinal(column);
            return record.IsDBNull(ordinal) ? null : record.GetValue(ordinal);
        }

        private static string GetReadOnlyConnectionString()
        {
            var server = Environment.GetEnvironmentVariable("HYPER_SAGE_REPORTING_SERVER") ?? Environment.GetEnvironmentVariable("HYPER_SAGE_COMPANY_SERVER") ?? Environment.GetEnvironmentVariable("HYPER_SAGE_SERVER");
            var database = SageRuntime.CompanyDatabase;
            var user = Environment.GetEnvironmentVariable("HYPER_SAGE_REPORTING_SQL_USERNAME") ?? Environment.GetEnvironmentVariable("HYPER_SAGE_SQL_USERNAME");
            var password = Environment.GetEnvironmentVariable("HYPER_SAGE_REPORTING_SQL_PASSWORD") ?? Environment.GetEnvironmentVariable("HYPER_SAGE_SQL_PASSWORD");
            if (String.IsNullOrWhiteSpace(server) || String.IsNullOrWhiteSpace(database) || String.IsNullOrWhiteSpace(user) || password == null)
                throw new InvalidOperationException("CRM Sage read connection is not configured.");
            return String.Format("Server={0};Database={1};User Id={2};Password={3};Encrypt=False;TrustServerCertificate=True;", server, database, user, password);
        }
    }

    public sealed class CrmQuotationRequest
    {
        public string QuoteNumber { get; set; }
        public string AccountCode { get; set; }
        public string CustomerName { get; set; }
        public string CustomerPhone { get; set; }
        public string CustomerVatNumber { get; set; }
        public string CustomerBpNumber { get; set; }
        public string ShipTo { get; set; }
        public string QuoteDate { get; set; }
        public string ValidUntil { get; set; }
        public string OrderReference { get; set; }
        public string Currency { get; set; }
        public double ExchangeRate { get; set; }
        public string WarehouseCode { get; set; }
        public string RepName { get; set; }
        public string Notes { get; set; }
        public bool ConfirmPost { get; set; }
        public List<CrmQuotationLineRequest> Lines { get; set; }
    }

    public sealed class CrmQuotationLineRequest
    {
        public string ItemCode { get; set; }
        public string Description { get; set; }
        public double Quantity { get; set; }
        public double UnitPrice { get; set; }
        public double DiscountPct { get; set; }
        public double VatPct { get; set; }
        public bool IsCustom { get; set; }
    }
}
