using System.Collections.Generic;

namespace SDK_Test
{
    public class WarehouseTransferRequest
    {
        public string ItemCode { get; set; }
        public string FromWarehouse { get; set; }
        public string ToWarehouse { get; set; }
        public decimal Quantity { get; set; }
        public System.DateTime? TransactionDate { get; set; }
        public string Reference { get; set; }
        public string Reference2 { get; set; }
        public string UserName { get; set; }
        public bool ConfirmPost { get; set; }
    }

    public class WarehouseIbtLineRequest
    {
        public string ItemCode { get; set; }
        public decimal Quantity { get; set; }
        public string Description { get; set; }
        public string Reference { get; set; }
    }

    public class WarehouseIbtRequest
    {
        public string FromWarehouse { get; set; }
        public string ToWarehouse { get; set; }
        public string InTransitWarehouse { get; set; }
        public string VarianceWarehouse { get; set; }
        public string DamagedWarehouse { get; set; }
        public string Description { get; set; }
        public string Reference1 { get; set; }
        public string Reference2 { get; set; }
        public string DeliveryNoteNumber { get; set; }
        public System.DateTime? TransactionDate { get; set; }
        public string UserName { get; set; }
        public string IdempotencyKey { get; set; }
        public bool ConfirmPost { get; set; }
        public List<WarehouseIbtLineRequest> Lines { get; set; }
    }
}
