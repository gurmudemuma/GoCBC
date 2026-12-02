package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

// ==================== PAYMENT SETTLEMENT STRUCTURE ====================

type PaymentSettlement struct {
	PaymentID       string  `json:"paymentId"`
	ContractID      string  `json:"contractId"`
	ExporterID      string  `json:"exporterId"`
	LCID            string  `json:"lcId"`
	Amount          float64 `json:"amount"`
	Currency        string  `json:"currency"`
	ExchangeRate    float64 `json:"exchangeRate"`
	AmountBirr      float64 `json:"amountBirr"`
	RetentionRate   float64 `json:"retentionRate"`   // NBE retention percentage (NBE FXD/01/2024: 100% allowed)
	RetainedAmount  float64 `json:"retainedAmount"`  // Amount retained in forex
	ConvertedAmount float64 `json:"convertedAmount"` // Amount converted to Birr
	// ==================== RETENTION CONVERSION FIELDS ====================
	// Set by ConvertRetention (LEG3 M-5): the retained policy share converted
	// to birr. The service had a convertRetention that called a
	// ConvertRetention chaincode function which did not exist, and a PG
	// update against columns that did not exist either (migration 073).
	// PG mirrors these in payments.exchange_rate / amount_birr /
	// converted_by / conversion_ref / conversion_date.
	RetentionConverted      bool    `json:"retentionConverted"`
	RetentionExchangeRate   float64 `json:"retentionExchangeRate"`
	RetentionAmountBirr     float64 `json:"retentionAmountBirr"`
	RetentionConvertedBy    string  `json:"retentionConvertedBy"`
	RetentionConversionRef  string  `json:"retentionConversionRef"`
	RetentionConversionDate string  `json:"retentionConversionDate"`
	// ==================== RETENTION RELEASE FIELDS ====================
	// Set by RecordRetentionRelease (LEG3 F4): the non-retained policy share
	// USD released to the exporter after settlement. Like
	// ConvertRetention / RecordForexRepatriation, recording the release
	// does NOT change Status — no value in the payment machine
	// represents the disbursement, so the payment stays SETTLED (or
	// CONFIRMED after ConfirmSettlement). PG mirrors this in
	// payments.retention_status = 'RELEASED'.
	RetentionReleased       bool         `json:"retentionReleased"`
	RetentionReleaseAmount  float64      `json:"retentionReleaseAmount"`
	RetentionReleasedBy     string       `json:"retentionReleasedBy"`
	RetentionReleasedByMSP  string       `json:"retentionReleasedByMsp"`
	RetentionReleaseRef     string       `json:"retentionReleaseRef"`
	RetentionReleaseDate    string       `json:"retentionReleaseDate"`
	Status                  string       `json:"status"`        // PENDING, DOCUMENTS_SUBMITTED, VERIFIED, SWIFT_INITIATED, SWIFT_RECEIVED, SETTLED, CONFIRMED
	PaymentMethod           string       `json:"paymentMethod"` // LC, CAD, TT_ADVANCE, TT_POST, ADVANCE
	PaymentDate             string       `json:"paymentDate"`
	ReceivingBank           string       `json:"receivingBank"`      // Ethiopian bank
	ReceivingBankBIC        string       `json:"receivingBankBic"`   // SWIFT BIC code
	PayingBank              string       `json:"payingBank"`         // Foreign bank
	PayingBankBIC           string       `json:"payingBankBic"`      // Foreign bank BIC
	BeneficiaryName         string       `json:"beneficiaryName"`    // Exporter name
	BeneficiaryAccount      string       `json:"beneficiaryAccount"` // Exporter account number
	Documents               []string     `json:"documents"`          // B/L, Invoice, etc.
	SWIFTDetails            SWIFTMessage `json:"swiftDetails"`       // SWIFT message details
	VerifiedBy              string       `json:"verifiedBy"`
	VerifiedByID            string       `json:"verifiedById"`   // ✅ X.509 certificate of verifier
	NBEApprovalRef          string       `json:"nbeApprovalRef"` // NBE approval for payment
	ApprovedBy              string       `json:"approvedBy"`     // ✅ X.509 certificate of NBE approver
	ApprovedByMSP           string       `json:"approvedByMsp"`  // ✅ MSP ID of NBE approver
	Comments                string       `json:"comments"`
	InitiatedBy             string       `json:"initiatedBy"`          // ✅ X.509 certificate of initiator
	DocumentsSubmittedBy    string       `json:"documentsSubmittedBy"` // ✅ X.509 certificate of document submitter
	DocumentsSubmittedAt    string       `json:"documentsSubmittedAt,omitempty" metadata:",optional"`
	DocumentsReviewedAt     string       `json:"documentsReviewedAt,omitempty" metadata:",optional"`
	DocumentReviewRejected  bool         `json:"documentReviewRejected"`
	DocumentRejectionReason string       `json:"documentRejectionReason"`
	DocumentRejectedBy      string       `json:"documentRejectedBy"`
	DocumentRejectedByMSP   string       `json:"documentRejectedByMsp"`
	DocumentRejectedAt      string       `json:"documentRejectedAt"`
	ReleasedBy              string       `json:"releasedBy"`
	ReleasedByMSP           string       `json:"releasedByMsp"`
	ReleasedAt              string       `json:"releasedAt"`
	SettledBy               string       `json:"settledBy"` // ✅ X.509 certificate of settler
	// ✅ MSP Identity Fields for Rejection and Updates
	RejectedBy       string `json:"rejectedBy"`       // ✅ X.509 certificate of rejecter
	RejectedByMSP    string `json:"rejectedByMsp"`    // ✅ MSP ID of rejecter
	LastUpdatedBy    string `json:"lastUpdatedBy"`    // ✅ X.509 certificate of last updater
	LastUpdatedByMSP string `json:"lastUpdatedByMsp"` // ✅ MSP ID of last updater
	// ==================== SETTLEMENT CONFIRMATION FIELDS ====================
	// Set by ConfirmSettlement (SETTLED -> CONFIRMED).
	ConfirmedBy         string `json:"confirmedBy"`      // ✅ X.509 certificate of confirmer
	ConfirmedByMSP      string `json:"confirmedByMsp"`   // ✅ MSP ID of confirmer
	ConfirmationType    string `json:"confirmationType"` // BANK_VERIFICATION, NBE_APPROVAL, FOREX_REPATRIATION
	ConfirmationDate    string `json:"confirmationDate"` // When settlement was confirmed
	ConfirmationRemarks string `json:"confirmationRemarks"`
	// ==================== FOREX REPATRIATION FIELDS ====================
	// Set by RecordForexRepatriation on a SETTLED or CONFIRMED payment.
	// Recording repatriation does NOT change Status (no status in the
	// payment machine represents it; the NBE repatriation entity in
	// repatriation.go tracks the compliance lifecycle separately).
	RepatriationAmount         float64 `json:"repatriationAmount"`
	RepatriationCurrency       string  `json:"repatriationCurrency"`
	RepatriationExchangeRate   float64 `json:"repatriationExchangeRate"`
	RepatriationSWIFTReference string  `json:"repatriationSwiftReference"`
	RepatriationNBEApprovalRef string  `json:"repatriationNbeApprovalRef"`
	RepatriationDate           string  `json:"repatriationDate"`
	// Link to the SWIFT message evidencing this payment (set by
	// LinkSWIFTMessageToPayment in swift.go).
	LinkedSWIFTMessageID string    `json:"linkedSwiftMessageId"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt"`

	// ==================== PAYMENT METHOD-SPECIFIC FIELDS ====================
	// Added June 26, 2026 for payment method differentiation
	PaymentStage        string  `json:"paymentStage"`        // ADVANCE, BALANCE, FULL
	AdvancePercentage   float64 `json:"advancePercentage"`   // e.g., 30.0 for 30%
	AdvanceAmount       float64 `json:"advanceAmount"`       // Amount of advance payment
	BalanceAmount       float64 `json:"balanceAmount"`       // Remaining balance
	DocumentsHeldBy     string  `json:"documentsHeldBy"`     // EXPORTER_BANK, BUYER_BANK, RELEASED, DIRECT
	DocumentReleaseDate string  `json:"documentReleaseDate"` // When documents released to buyer
	RiskProfile         string  `json:"riskProfile"`         // LOW, MEDIUM, HIGH
	BankGuarantee       bool    `json:"bankGuarantee"`       // true for LC only
	UCP600Compliance    bool    `json:"ucp600Compliance"`    // true for LC only
	URC522Compliance    bool    `json:"urc522Compliance"`    // true for CAD only
	ProformaInvoice     string  `json:"proformaInvoice"`     // For ADVANCE method
	ShipmentID          string  `json:"shipmentId"`          // Link to shipment (for CAD validation)
}

// SWIFT Message structure for payment tracking
type SWIFTMessage struct {
	MessageType     string    `json:"messageType"`     // MT103, MT700, MT799, etc.
	SWIFTReference  string    `json:"swiftReference"`  // Unique SWIFT reference number
	SenderBIC       string    `json:"senderBic"`       // Sender bank BIC
	ReceiverBIC     string    `json:"receiverBic"`     // Receiver bank BIC
	ValueDate       string    `json:"valueDate"`       // Payment value date
	SentDate        time.Time `json:"sentDate"`        // SWIFT message sent timestamp
	ReceivedDate    string    `json:"receivedDate"`    // SWIFT message received timestamp
	Intermediary1   string    `json:"intermediary1"`   // Intermediary bank 1 (if any)
	Intermediary2   string    `json:"intermediary2"`   // Intermediary bank 2 (if any)
	Charges         string    `json:"charges"`         // OUR/SHA/BEN
	RemittanceInfo  string    `json:"remittanceInfo"`  // Payment details/reference
	Status          string    `json:"status"`          // SENT, IN_TRANSIT, RECEIVED, SETTLED, REJECTED
	RejectionReason string    `json:"rejectionReason"` // If rejected
}

// ==================== PAYMENT METHOD DIFFERENTIATION ====================
// Added June 26, 2026 - Each payment method has unique workflow requirements

// validatePaymentMethod - Validate payment method value
func validatePaymentMethod(method string) error {
	validMethods := map[string]bool{
		"LC":         true, // Letter of Credit (bank guaranteed, UCP 600)
		"CAD":        true, // Cash Against Documents (no guarantee, URC 522)
		"TT_ADVANCE": true, // Telegraphic Transfer - Advance (payment before shipment)
		"TT_POST":    true, // Telegraphic Transfer - Post-shipment (payment after)
		"ADVANCE":    true, // Advance Payment (payment before production)
	}
	if !validMethods[method] {
		return fmt.Errorf("invalid payment method: %s (valid: LC, CAD, TT_ADVANCE, TT_POST, ADVANCE)", method)
	}
	return nil
}

// validateStatusTransition - Validate if status transition is allowed for payment method
func validateStatusTransition(currentStatus, newStatus, paymentMethod string) error {
	// Define valid transitions per payment method
	//
	// NOTE (status-transition audit): the LC table used to route through
	// UNDER_VERIFICATION -> VERIFICATION_PASSED -> PAYMENT_AUTHORIZED,
	// states no transaction function ever assigns. The implemented
	// chaincode path is PENDING -> DOCUMENTS_SUBMITTED -> VERIFIED ->
	// SWIFT_INITIATED -> SWIFT_RECEIVED -> SETTLED (VerifyPaymentDocuments
	// sets VERIFIED; SettlePayment accepts VERIFIED and SWIFT_RECEIVED),
	// so UpdatePaymentStatus could never set VERIFIED and could never move
	// a payment out of VERIFIED. The table below now matches the
	// implemented path and the API statusManager PAYMENT table.
	validTransitions := map[string]map[string][]string{
		"LC": {
			"PENDING":             []string{"DOCUMENTS_SUBMITTED"},
			"DOCUMENTS_SUBMITTED": []string{"VERIFIED", "REJECTED"},
			"VERIFIED":            []string{"SWIFT_INITIATED", "SETTLED"},
			"SWIFT_INITIATED":     []string{"SWIFT_RECEIVED", "REJECTED"},
			"SWIFT_RECEIVED":      []string{"SETTLED"},
			"SETTLED":             []string{"DOCUMENTS_RELEASED", "CONFIRMED"},
			"CONFIRMED":           []string{"DOCUMENTS_RELEASED"},
		},
		"CAD": {
			"PENDING":                []string{"GOODS_SHIPPED"},
			"GOODS_SHIPPED":          []string{"DOCUMENTS_SENT_TO_BANK"},
			"DOCUMENTS_SENT_TO_BANK": []string{"DOCUMENTS_FORWARDED"},
			"DOCUMENTS_FORWARDED":    []string{"BUYER_NOTIFIED"},
			"BUYER_NOTIFIED":         []string{"PAYMENT_RECEIVED", "REJECTED"},
			"PAYMENT_RECEIVED":       []string{"DOCUMENTS_RELEASED"},
			"DOCUMENTS_RELEASED":     []string{"SETTLED"},
		},
		"TT_ADVANCE": {
			"PENDING":           []string{"ADVANCE_REQUESTED"},
			"ADVANCE_REQUESTED": []string{"ADVANCE_RECEIVED"},
			"ADVANCE_RECEIVED":  []string{"GOODS_SHIPPED"},
			"GOODS_SHIPPED":     []string{"BALANCE_REQUESTED", "SETTLED"}, // SETTLED if 100% advance
			"BALANCE_REQUESTED": []string{"BALANCE_RECEIVED"},
			"BALANCE_RECEIVED":  []string{"SETTLED"},
		},
		"TT_POST": {
			"PENDING":                 []string{"GOODS_SHIPPED"},
			"GOODS_SHIPPED":           []string{"DOCUMENTS_SENT_DIRECTLY"},
			"DOCUMENTS_SENT_DIRECTLY": []string{"PAYMENT_AWAITED"},
			"PAYMENT_AWAITED":         []string{"PAYMENT_RECEIVED"},
			"PAYMENT_RECEIVED":        []string{"SETTLED"},
		},
		"ADVANCE": {
			"PENDING":             []string{"PROFORMA_ISSUED"},
			"PROFORMA_ISSUED":     []string{"ADVANCE_RECEIVED"},
			"ADVANCE_RECEIVED":    []string{"CONTRACT_REGISTERED"},
			"CONTRACT_REGISTERED": []string{"COFFEE_SOURCING"},
			"COFFEE_SOURCING":     []string{"QUALITY_INSPECTION"},
			"QUALITY_INSPECTION":  []string{"GOODS_SHIPPED"},
			"GOODS_SHIPPED":       []string{"BALANCE_REQUESTED", "SETTLED"}, // SETTLED if 100% advance
			"BALANCE_REQUESTED":   []string{"BALANCE_RECEIVED"},
			"BALANCE_RECEIVED":    []string{"SETTLED"},
		},
	}

	// Get allowed transitions for this payment method
	methodTransitions, ok := validTransitions[paymentMethod]
	if !ok {
		return fmt.Errorf("no transition rules defined for payment method: %s", paymentMethod)
	}

	// Get allowed next statuses for current status
	allowedNext, ok := methodTransitions[currentStatus]
	if !ok {
		return fmt.Errorf("invalid current status '%s' for payment method %s", currentStatus, paymentMethod)
	}

	// Check if new status is in allowed list
	for _, allowed := range allowedNext {
		if allowed == newStatus {
			return nil // Valid transition
		}
	}

	return fmt.Errorf("invalid status transition from '%s' to '%s' for payment method %s",
		currentStatus, newStatus, paymentMethod)
}

// getPaymentMethodMetadata - Get metadata for payment method (risk, guarantee, etc.)
func getPaymentMethodMetadata(method string) (string, bool, bool, bool) {
	// Returns: riskProfile, bankGuarantee, ucp600Compliance, urc522Compliance
	metadata := map[string]struct {
		risk      string
		guarantee bool
		ucp600    bool
		urc522    bool
	}{
		"LC":         {"LOW", true, true, false},
		"CAD":        {"MEDIUM", false, false, true},
		"TT_ADVANCE": {"LOW", false, false, false},
		"TT_POST":    {"HIGH", false, false, false},
		"ADVANCE":    {"LOW", false, false, false},
	}

	m := metadata[method]
	return m.risk, m.guarantee, m.ucp600, m.urc522
}

// ==================== PAYMENT FUNCTIONS ====================

// InitiatePayment - Exporter initiates payment process with SWIFT details
// AUTO-MAPS: Amount, currency, beneficiary details from LC and exporter data
// VALIDATES: Payment method prerequisites (LC must exist, shipment must have B/L, etc.)
func (c *CoffeeContract) InitiatePayment(ctx contractapi.TransactionContextInterface,
	paymentID, contractID, exporterID, lcID, amountStr, currency, receivingBank,
	receivingBankBIC, beneficiaryName, beneficiaryAccount, paymentMethod string) error {
	return c.initiatePayment(ctx, paymentID, contractID, exporterID, lcID, amountStr,
		currency, receivingBank, receivingBankBIC, beneficiaryName, beneficiaryAccount,
		paymentMethod, "")
}

// InitiateShipmentPayment is the exporter path. It binds the payment to the
// delivered shipment on-ledger before creating the canonical payment record.
func (c *CoffeeContract) InitiateShipmentPayment(ctx contractapi.TransactionContextInterface,
	shipmentID, paymentID, contractID, exporterID, lcID, amountStr, currency, receivingBank,
	receivingBankBIC, beneficiaryName, beneficiaryAccount, paymentMethod string) error {
	initiatorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("InitiateShipmentPayment: failed to get initiator MSP ID: %w", err)
	}
	if initiatorMSP != "ECTAMSP" {
		return fmt.Errorf("InitiateShipmentPayment: unauthorized - only ECTA exporters can initiate a shipment payment, got: %s", initiatorMSP)
	}
	if err := ValidateID(shipmentID, "shipmentID"); err != nil {
		return fmt.Errorf("InitiateShipmentPayment: %w", err)
	}
	if paymentID != "PAY-"+shipmentID {
		return fmt.Errorf("InitiateShipmentPayment: payment ID must be PAY-<shipmentID>")
	}
	shipment, err := c.ReadShipment(ctx, shipmentID)
	if err != nil {
		return fmt.Errorf("InitiateShipmentPayment: %w", err)
	}
	if shipment.Status != "DELIVERED" {
		return fmt.Errorf("InitiateShipmentPayment: shipment %s must be DELIVERED, current status: %s", shipmentID, shipment.Status)
	}
	if shipment.ContractID != contractID || shipment.ExporterID != exporterID {
		return fmt.Errorf("InitiateShipmentPayment: shipment %s contract/exporter does not match the payment", shipmentID)
	}
	amount, err := strconv.ParseFloat(amountStr, 64)
	if err != nil {
		return fmt.Errorf("InitiateShipmentPayment: invalid payment amount: %w", err)
	}
	if math.Abs(amount-shipment.ValueUSD) > 0.01 {
		return fmt.Errorf("InitiateShipmentPayment: payment amount %.2f must match shipment value %.2f", amount, shipment.ValueUSD)
	}
	existingPaymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("InitiateShipmentPayment: failed to read existing payment %s: %w", paymentID, err)
	}
	if existingPaymentJSON != nil {
		var existing PaymentSettlement
		if err := json.Unmarshal(existingPaymentJSON, &existing); err != nil {
			return fmt.Errorf("InitiateShipmentPayment: failed to decode existing payment %s: %w", paymentID, err)
		}
		if existing.ContractID != contractID || existing.ExporterID != exporterID || existing.LCID != lcID ||
			!strings.EqualFold(existing.Currency, currency) || math.Abs(existing.Amount-amount) > 0.01 ||
			!strings.EqualFold(existing.PaymentMethod, paymentMethod) {
			return fmt.Errorf("InitiateShipmentPayment: existing payment %s does not match the shipment transaction", paymentID)
		}
		if existing.ShipmentID != "" && existing.ShipmentID != shipmentID {
			return fmt.Errorf("InitiateShipmentPayment: payment %s is already linked to shipment %s", paymentID, existing.ShipmentID)
		}
		if existing.ShipmentID == shipmentID {
			return nil
		}
		ledgerNow, err := ledgerTransactionTime(ctx)
		if err != nil {
			return fmt.Errorf("InitiateShipmentPayment: failed to read Fabric transaction timestamp: %w", err)
		}
		previousStatus := existing.Status
		existing.ShipmentID = shipmentID
		existing.UpdatedAt = ledgerNow
		updatedPaymentJSON, err := json.Marshal(existing)
		if err != nil {
			return fmt.Errorf("InitiateShipmentPayment: failed to marshal linked payment: %w", err)
		}
		if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, updatedPaymentJSON); err != nil {
			return fmt.Errorf("InitiateShipmentPayment: failed to link payment to shipment: %w", err)
		}
		if err := c.CreateAuditLog(ctx, "LINK_SHIPMENT", "PAYMENT", paymentID, previousStatus, existing.Status,
			[]FieldChange{{FieldName: "shipmentId", OldValue: "", NewValue: shipmentID, DataType: "string"}},
			fmt.Sprintf("Linked existing exporter payment %s to delivered shipment %s", paymentID, shipmentID), ComplianceMetadata{UCP600Check: paymentMethod == "LC"}); err != nil {
			return fmt.Errorf("InitiateShipmentPayment: failed to create shipment-link audit record: %w", err)
		}
		return nil
	}
	return c.initiatePayment(ctx, paymentID, contractID, exporterID, lcID, amountStr,
		currency, receivingBank, receivingBankBIC, beneficiaryName, beneficiaryAccount,
		paymentMethod, shipmentID)
}

// LinkExistingPaymentToShipment repairs legacy exporter payments that were
// created before shipment IDs were recorded on the ledger. It cannot create a
// payment or change its financial terms; the canonical payment ID, shipment,
// exporter, contract, amount, and LC must already agree.
func (c *CoffeeContract) LinkExistingPaymentToShipment(ctx contractapi.TransactionContextInterface,
	paymentID, shipmentID string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to get initiator MSP ID: %w", err)
	}
	if actorMSP != "BanksMSP" && actorMSP != "ECTAMSP" {
		return fmt.Errorf("LinkExistingPaymentToShipment: unauthorized - only BanksMSP or ECTAMSP can link a legacy exporter payment, got: %s", actorMSP)
	}
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: %w", err)
	}
	if err := ValidateID(shipmentID, "shipmentID"); err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: %w", err)
	}
	if paymentID != "PAY-"+shipmentID {
		return fmt.Errorf("LinkExistingPaymentToShipment: payment ID must be PAY-<shipmentID>")
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: payment %s does not exist", paymentID)
	}
	var payment PaymentSettlement
	if err := json.Unmarshal(paymentJSON, &payment); err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to decode payment %s: %w", paymentID, err)
	}
	if payment.ShipmentID != "" && payment.ShipmentID != shipmentID {
		return fmt.Errorf("LinkExistingPaymentToShipment: payment %s is already linked to shipment %s", paymentID, payment.ShipmentID)
	}

	shipment, err := c.ReadShipment(ctx, shipmentID)
	if err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: %w", err)
	}
	if shipment.Status != "DELIVERED" {
		return fmt.Errorf("LinkExistingPaymentToShipment: shipment %s must be DELIVERED, current status: %s", shipmentID, shipment.Status)
	}
	if shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
		return fmt.Errorf("LinkExistingPaymentToShipment: shipment %s contract/exporter does not match payment %s", shipmentID, paymentID)
	}
	if math.Abs(payment.Amount-shipment.ValueUSD) > 0.01 {
		return fmt.Errorf("LinkExistingPaymentToShipment: payment amount %.2f does not match shipment value %.2f", payment.Amount, shipment.ValueUSD)
	}

	if payment.LCID != "" {
		lcJSON, err := ctx.GetStub().GetState("LC_" + payment.LCID)
		if err != nil {
			return fmt.Errorf("LinkExistingPaymentToShipment: failed to read LC %s: %w", payment.LCID, err)
		}
		if lcJSON == nil {
			return fmt.Errorf("LinkExistingPaymentToShipment: linked LC %s does not exist", payment.LCID)
		}
		var lc LetterOfCredit
		if err := json.Unmarshal(lcJSON, &lc); err != nil {
			return fmt.Errorf("LinkExistingPaymentToShipment: failed to decode linked LC %s: %w", payment.LCID, err)
		}
		if lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID {
			return fmt.Errorf("LinkExistingPaymentToShipment: payment %s contract/exporter does not match linked LC %s", paymentID, payment.LCID)
		}
		if lc.ShipmentID != "" && lc.ShipmentID != shipmentID {
			return fmt.Errorf("LinkExistingPaymentToShipment: shipment %s does not match linked LC shipment %s", shipmentID, lc.ShipmentID)
		}
		if !strings.EqualFold(lc.Currency, payment.Currency) || payment.Amount > lc.Amount+0.01 {
			return fmt.Errorf("LinkExistingPaymentToShipment: payment amount or currency exceeds linked LC terms")
		}
	}
	if payment.ShipmentID == shipmentID {
		return nil
	}

	ledgerNow, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to read Fabric transaction timestamp: %w", err)
	}
	previousStatus := payment.Status
	payment.ShipmentID = shipmentID
	payment.UpdatedAt = ledgerNow
	updatedPaymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, updatedPaymentJSON); err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to link payment to shipment: %w", err)
	}
	if err := c.CreateAuditLog(ctx, "LINK_SHIPMENT", "PAYMENT", paymentID, previousStatus, payment.Status,
		[]FieldChange{{FieldName: "shipmentId", OldValue: "", NewValue: shipmentID, DataType: "string"}},
		fmt.Sprintf("Linked legacy exporter payment %s to delivered shipment %s", paymentID, shipmentID), ComplianceMetadata{UCP600Check: payment.LCID != ""}); err != nil {
		return fmt.Errorf("LinkExistingPaymentToShipment: failed to create shipment-link audit record: %w", err)
	}
	return nil
}

func forexSnapshotWindowIsValid(effectiveAt time.Time, status string, updatedAt time.Time, expiry string, allocatedAt time.Time) (bool, error) {
	if effectiveAt.IsZero() || effectiveAt.After(allocatedAt) {
		return false, nil
	}
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "ACTIVE":
	case "SUPERSEDED", "INACTIVE":
		if updatedAt.IsZero() || !updatedAt.After(allocatedAt) {
			return false, nil
		}
	default:
		return false, nil
	}
	if strings.TrimSpace(expiry) != "" {
		expiresAt, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(expiry))
		if err != nil {
			if dateOnly, dateErr := time.Parse("2006-01-02", strings.TrimSpace(expiry)); dateErr == nil {
				expiresAt = dateOnly.Add(24 * time.Hour)
			} else {
				return false, fmt.Errorf("invalid snapshot expiry date %q: %w", expiry, err)
			}
		}
		if !expiresAt.After(allocatedAt) {
			return false, nil
		}
	}
	return true, nil
}

// resolveForexAllocationSnapshots validates any existing snapshot references
// or restores the exact NBE rate and policy that were in force when this
// allocation was made. It never substitutes today's active terms.
func (c *CoffeeContract) resolveForexAllocationSnapshots(ctx contractapi.TransactionContextInterface,
	forex *ForexAllocation, allocatedAt time.Time) ([]FieldChange, error) {
	changes := make([]FieldChange, 0, 2)
	if forex.ExchangeRate <= 0 || forex.RetentionRate < 0 || forex.RetentionRate > 100 {
		return nil, fmt.Errorf("allocated forex rate or retention terms are invalid")
	}
	var selectedRate *ExchangeRate
	if rateID := strings.TrimSpace(forex.ExchangeRateID); rateID != "" {
		rateJSON, err := ctx.GetStub().GetState("RATE_" + rateID)
		if err != nil {
			return nil, fmt.Errorf("failed to read linked NBE rate %s: %w", rateID, err)
		}
		if rateJSON == nil {
			return nil, fmt.Errorf("linked NBE rate %s does not exist", rateID)
		}
		var rate ExchangeRate
		if err := json.Unmarshal(rateJSON, &rate); err != nil {
			return nil, fmt.Errorf("failed to decode linked NBE rate %s: %w", rateID, err)
		}
		selectedRate = &rate
	} else {
		rates, err := c.QueryAllExchangeRates(ctx)
		if err != nil {
			return nil, fmt.Errorf("failed to read NBE exchange-rate history: %w", err)
		}
		for _, candidate := range rates {
			if !strings.EqualFold(candidate.Currency, forex.Currency) || math.Abs(candidate.MidRate-forex.ExchangeRate) > 0.0001 {
				continue
			}
			validAtAllocation, err := forexSnapshotWindowIsValid(candidate.EffectiveDate, candidate.Status, candidate.UpdatedAt, "", allocatedAt)
			if err != nil {
				return nil, fmt.Errorf("failed to validate historical NBE rate %s: %w", candidate.RateID, err)
			}
			if !validAtAllocation {
				continue
			}
			if selectedRate == nil || candidate.EffectiveDate.After(selectedRate.EffectiveDate) ||
				(candidate.EffectiveDate.Equal(selectedRate.EffectiveDate) && candidate.RateID > selectedRate.RateID) {
				selectedRate = candidate
			}
		}
		if selectedRate == nil {
			return nil, fmt.Errorf("no NBE rate snapshot matching %.4f %s was active at forex allocation time", forex.ExchangeRate, forex.Currency)
		}
		forex.ExchangeRateID = selectedRate.RateID
		changes = append(changes, FieldChange{FieldName: "exchangeRateId", OldValue: "", NewValue: selectedRate.RateID, DataType: "string"})
	}
	rateValidAtAllocation, err := forexSnapshotWindowIsValid(selectedRate.EffectiveDate, selectedRate.Status, selectedRate.UpdatedAt, "", allocatedAt)
	if err != nil || !rateValidAtAllocation || !strings.EqualFold(selectedRate.Currency, forex.Currency) || math.Abs(selectedRate.MidRate-forex.ExchangeRate) > 0.0001 {
		return nil, fmt.Errorf("linked NBE rate snapshot does not match the forex currency, rate, and allocation date")
	}

	var selectedPolicy *RetentionPolicy
	if policyID := strings.TrimSpace(forex.RetentionPolicyID); policyID != "" {
		policyJSON, err := ctx.GetStub().GetState("POLICY_" + policyID)
		if err != nil {
			return nil, fmt.Errorf("failed to read linked NBE retention policy %s: %w", policyID, err)
		}
		if policyJSON == nil {
			return nil, fmt.Errorf("linked NBE retention policy %s does not exist", policyID)
		}
		var policy RetentionPolicy
		if err := json.Unmarshal(policyJSON, &policy); err != nil {
			return nil, fmt.Errorf("failed to decode linked NBE retention policy %s: %w", policyID, err)
		}
		selectedPolicy = &policy
	} else {
		policies, err := ctx.GetStub().GetStateByRange("POLICY_", "POLICY_~")
		if err != nil {
			return nil, fmt.Errorf("failed to read NBE retention-policy history: %w", err)
		}
		defer policies.Close()
		for policies.HasNext() {
			entry, err := policies.Next()
			if err != nil {
				return nil, fmt.Errorf("failed to iterate NBE retention-policy history: %w", err)
			}
			var candidate RetentionPolicy
			if err := json.Unmarshal(entry.Value, &candidate); err != nil {
				return nil, fmt.Errorf("failed to decode NBE retention policy %s: %w", entry.Key, err)
			}
			if !strings.EqualFold(candidate.CommodityType, "COFFEE") || math.Abs(candidate.RetentionRate-forex.RetentionRate) > 0.0001 {
				continue
			}
			validAtAllocation, err := forexSnapshotWindowIsValid(candidate.EffectiveDate, candidate.Status, candidate.UpdatedAt, candidate.ExpiryDate, allocatedAt)
			if err != nil {
				return nil, fmt.Errorf("failed to validate historical NBE policy %s: %w", candidate.PolicyID, err)
			}
			if !validAtAllocation {
				continue
			}
			if selectedPolicy == nil || candidate.EffectiveDate.After(selectedPolicy.EffectiveDate) ||
				(candidate.EffectiveDate.Equal(selectedPolicy.EffectiveDate) && candidate.PolicyID > selectedPolicy.PolicyID) {
				copy := candidate
				selectedPolicy = &copy
			}
		}
		if selectedPolicy == nil {
			return nil, fmt.Errorf("no COFFEE retention-policy snapshot matching %.4f%% was active at forex allocation time", forex.RetentionRate)
		}
		forex.RetentionPolicyID = selectedPolicy.PolicyID
		changes = append(changes, FieldChange{FieldName: "retentionPolicyId", OldValue: "", NewValue: selectedPolicy.PolicyID, DataType: "string"})
	}
	policyValidAtAllocation, err := forexSnapshotWindowIsValid(selectedPolicy.EffectiveDate, selectedPolicy.Status, selectedPolicy.UpdatedAt, selectedPolicy.ExpiryDate, allocatedAt)
	if err != nil || !policyValidAtAllocation || !strings.EqualFold(selectedPolicy.CommodityType, "COFFEE") || math.Abs(selectedPolicy.RetentionRate-forex.RetentionRate) > 0.0001 {
		return nil, fmt.Errorf("linked NBE retention policy snapshot does not match the COFFEE retention terms and allocation date")
	}
	return changes, nil
}

// ReconcileVerifiedPaymentForRelease repairs the legacy state where a bank
// review was recorded as VERIFIED but the payment/LC shipment links and LC
// lifecycle transition were not committed with it. It never changes payment
// terms, document review results, or funds. The standard release transaction
// still performs the NBE rate, retention policy, amount, and status checks.
func (c *CoffeeContract) ReconcileVerifiedPaymentForRelease(ctx contractapi.TransactionContextInterface,
	lcID, paymentID, shipmentID string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to get bank MSP ID: %w", err)
	}
	if actorMSP != "BanksMSP" {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: unauthorized - only BanksMSP can reconcile a verified payment review, got: %s", actorMSP)
	}
	for _, item := range []struct{ field, value string }{{"lcID", lcID}, {"paymentID", paymentID}, {"shipmentID", shipmentID}} {
		if err := ValidateID(item.value, item.field); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: %w", err)
		}
	}
	if paymentID != "PAY-"+shipmentID {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment ID must be PAY-<shipmentID>")
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment %s does not exist", paymentID)
	}
	var payment PaymentSettlement
	if err := json.Unmarshal(paymentJSON, &payment); err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to decode payment: %w", err)
	}
	verifiedDocumentCount := 0
	for _, documentID := range payment.Documents {
		if strings.TrimSpace(documentID) != "" {
			verifiedDocumentCount++
		}
	}
	if payment.Status != "VERIFIED" || payment.DocumentReviewRejected || strings.TrimSpace(payment.VerifiedBy) == "" || verifiedDocumentCount == 0 {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment must have a successful bank verification and submitted documents")
	}
	if payment.PaymentID != paymentID || payment.LCID != lcID || payment.PaymentMethod != "LC" {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment ID, LC, or payment method does not match the requested reconciliation")
	}
	if payment.ShipmentID != "" && payment.ShipmentID != shipmentID {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment is already linked to shipment %s", payment.ShipmentID)
	}

	shipment, err := c.ReadShipment(ctx, shipmentID)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to read shipment %s: %w", shipmentID, err)
	}
	if shipment.Status != "DELIVERED" || shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: shipment must be DELIVERED and match the payment contract/exporter")
	}
	if math.Abs(payment.Amount-shipment.ValueUSD) > 0.01 {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment amount %.2f does not match shipment value %.2f", payment.Amount, shipment.ValueUSD)
	}

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to read LC %s: %w", lcID, err)
	}
	if lcJSON == nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: LC %s does not exist", lcID)
	}
	var lc LetterOfCredit
	if err := json.Unmarshal(lcJSON, &lc); err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to decode LC: %w", err)
	}
	if lc.LCID != lcID || lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment contract/exporter does not match LC %s", lcID)
	}
	if lc.Status != "FOREX_ALLOCATED" && lc.Status != "UTILIZED" {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: LC must be FOREX_ALLOCATED or already UTILIZED, current status: %s", lc.Status)
	}
	if lc.ShipmentID != "" && lc.ShipmentID != shipmentID {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: shipment does not match the LC's existing shipment link")
	}
	if !strings.EqualFold(strings.TrimSpace(lc.Currency), strings.TrimSpace(payment.Currency)) || payment.Amount <= 0 || payment.Amount > lc.Amount+0.01 {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: payment amount or currency does not match LC terms")
	}

	forexID := "FOREX_" + lcID + "_REQUEST"
	forexKey := "FOREX_" + forexID
	forexJSON, err := ctx.GetStub().GetState(forexKey)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to read linked NBE forex allocation: %w", err)
	}
	if forexJSON == nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: linked NBE forex allocation does not exist")
	}
	var forex ForexAllocation
	if err := json.Unmarshal(forexJSON, &forex); err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to decode linked NBE forex allocation: %w", err)
	}
	if forex.ForexID != forexID || forex.Status != "ALLOCATED" || forex.LCID != lcID ||
		forex.ContractID != payment.ContractID || forex.ExporterID != payment.ExporterID ||
		!strings.EqualFold(strings.TrimSpace(forex.Currency), strings.TrimSpace(payment.Currency)) ||
		forex.AllocatedAmount+0.01 < payment.Amount || strings.TrimSpace(forex.NBEApprovalRef) == "" {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: NBE forex allocation must be ALLOCATED, approved, and match the payment and LC terms")
	}
	allocationTime, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(forex.AllocationDate))
	if err != nil || allocationTime.IsZero() {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: linked NBE forex allocation has no valid allocation date")
	}
	forexSnapshotChanges, err := c.resolveForexAllocationSnapshots(ctx, &forex, allocationTime)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: %w", err)
	}

	ledgerNow, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to read Fabric transaction timestamp: %w", err)
	}
	actorID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		actorID = actorMSP
	}
	if len(forexSnapshotChanges) > 0 {
		forex.UpdatedAt = ledgerNow
		updatedForexJSON, err := json.Marshal(forex)
		if err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to marshal linked NBE forex allocation: %w", err)
		}
		if err := ctx.GetStub().PutState(forexKey, updatedForexJSON); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to restore original NBE snapshot references: %w", err)
		}
		if err := c.CreateAuditLog(ctx, "RECONCILE_ALLOCATION_SNAPSHOTS", "FOREX", forexID, "ALLOCATED", "ALLOCATED",
			forexSnapshotChanges, fmt.Sprintf("Bank restored the original NBE rate and retention-policy snapshot references for allocation %s; allocation terms and status were preserved", forexID), ComplianceMetadata{NBECompliance: true, ComplianceNote: "Historical snapshots were matched to the original forex allocation time; no current terms were substituted"}); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to audit restored NBE snapshot references: %w", err)
		}
	}
	paymentChanged := payment.ShipmentID == ""
	oldLCStatus := lc.Status
	shipmentLinkMissing := lc.ShipmentID == ""
	utilizationDateMissing := strings.TrimSpace(lc.UtilizationDate) == ""
	lcChanged := lc.Status != "UTILIZED" || lc.ShipmentID == "" || utilizationDateMissing
	if paymentChanged {
		payment.ShipmentID = shipmentID
		payment.UpdatedAt = ledgerNow
		updatedPaymentJSON, err := json.Marshal(payment)
		if err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to marshal payment: %w", err)
		}
		if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, updatedPaymentJSON); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to link payment to shipment: %w", err)
		}
		if err := c.CreateAuditLog(ctx, "RECONCILE_VERIFIED_PAYMENT", "PAYMENT", paymentID, payment.Status, payment.Status,
			[]FieldChange{{FieldName: "shipmentId", OldValue: "", NewValue: shipmentID, DataType: "string"}},
			fmt.Sprintf("Bank reconciled the canonical shipment link for previously verified payment %s", paymentID), ComplianceMetadata{UCP600Check: true}); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to audit payment shipment link: %w", err)
		}
	}
	seenDocuments := make(map[string]bool, len(lc.Documents))
	for _, documentID := range lc.Documents {
		seenDocuments[documentID] = true
	}
	addedDocuments := 0
	for _, documentID := range payment.Documents {
		if documentID = strings.TrimSpace(documentID); documentID != "" && !seenDocuments[documentID] {
			lc.Documents = append(lc.Documents, documentID)
			seenDocuments[documentID] = true
			addedDocuments++
		}
	}
	lcChanged = lcChanged || addedDocuments > 0
	if lcChanged {
		lc.Status = "UTILIZED"
		lc.ShipmentID = shipmentID
		if strings.TrimSpace(lc.UtilizationDate) == "" {
			lc.UtilizationDate = ledgerNow.Format(time.RFC3339)
		}
		lc.LastUpdatedBy = actorID
		lc.LastUpdatedByMSP = actorMSP
		lc.UpdatedAt = ledgerNow
		updatedLCJSON, err := json.Marshal(lc)
		if err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to marshal LC: %w", err)
		}
		if err := ctx.GetStub().PutState("LC_"+lcID, updatedLCJSON); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to repair LC workflow state: %w", err)
		}
		changes := []FieldChange{}
		if oldLCStatus != "UTILIZED" {
			changes = append(changes, FieldChange{FieldName: "status", OldValue: oldLCStatus, NewValue: "UTILIZED", DataType: "string"})
		}
		if utilizationDateMissing {
			changes = append(changes, FieldChange{FieldName: "utilizationDate", OldValue: "", NewValue: lc.UtilizationDate, DataType: "date"})
		}
		if shipmentLinkMissing {
			changes = append(changes, FieldChange{FieldName: "shipmentId", OldValue: "", NewValue: shipmentID, DataType: "string"})
		}
		if addedDocuments > 0 {
			changes = append(changes, FieldChange{FieldName: "documents", OldValue: "", NewValue: fmt.Sprintf("%d verified payment documents linked", addedDocuments), DataType: "array"})
		}
		if err := c.CreateAuditLog(ctx, "RECONCILE_VERIFIED_PAYMENT", "LC", lcID, oldLCStatus, "UTILIZED", changes,
			fmt.Sprintf("Bank reconciled LC %s to the already verified payment %s; no payment was released", lcID, paymentID), ComplianceMetadata{UCP600Check: true, ComplianceNote: "Existing payment review preserved; ledger links repaired for standard release checks"}); err != nil {
			return fmt.Errorf("ReconcileVerifiedPaymentForRelease: failed to audit LC reconciliation: %w", err)
		}
	}
	return nil
}

func (c *CoffeeContract) initiatePayment(ctx contractapi.TransactionContextInterface,
	paymentID, contractID, exporterID, lcID, amountStr, currency, receivingBank,
	receivingBankBIC, beneficiaryName, beneficiaryAccount, paymentMethod, shipmentID string) error {

	// ✅ CAPTURE MSP IDENTITY of payment initiator
	initiatorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get initiator MSP ID: %w", err)
	}
	if initiatorMSP != "ECTAMSP" && !isBankMSP(initiatorMSP) {
		return fmt.Errorf("InitiatePayment: unauthorized - only ECTA exporters or bank members may initiate payments, got: %s", initiatorMSP)
	}
	if initiatorMSP == "ECTAMSP" && shipmentID == "" {
		return fmt.Errorf("InitiatePayment: ECTA exporters must use InitiateShipmentPayment so the payment is linked to its delivered shipment")
	}

	initiatorID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		initiatorID = initiatorMSP // Fallback
	}

	log.Printf("Payment %s initiated by: %s (MSP: %s)", paymentID, initiatorID, initiatorMSP)

	// VALIDATION: IDs
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}
	if err := ValidateID(contractID, "contractID"); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}
	if err := ValidateID(exporterID, "exporterID"); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}

	// VALIDATION: Payment method
	if err := ValidatePaymentMethod(paymentMethod); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}

	// VALIDATION: BIC code
	if err := ValidateBICCode(receivingBankBIC); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}

	// ==================== PAYMENT METHOD PREREQUISITES ====================
	var lc LetterOfCredit
	var lcExists bool

	// Fetch LC data for auto-mapping and validation
	fmt.Printf("InitiatePayment: Fetching LC %s for data mapping...\n", lcID)
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err == nil && lcJSON != nil {
		if json.Unmarshal(lcJSON, &lc) == nil {
			lcExists = true
		}
	}

	// Method-specific prerequisite checks
	switch paymentMethod {
	case "LC":
		// Exporter payment initiation follows forex allocation and delivery.
		if !lcExists {
			return fmt.Errorf("InitiatePayment: payment method LC requires valid Letter of Credit (LC ID: %s not found)", lcID)
		}
		if lc.ContractID != contractID || lc.ExporterID != exporterID {
			return fmt.Errorf("InitiatePayment: contract or exporter does not match linked LC %s", lcID)
		}
		if !strings.EqualFold(strings.TrimSpace(currency), strings.TrimSpace(lc.Currency)) && currency != "" && currency != "AUTO" {
			return fmt.Errorf("InitiatePayment: currency %s does not match linked LC currency %s", currency, lc.Currency)
		}
		if lc.Status != "FOREX_ALLOCATED" {
			return fmt.Errorf("InitiatePayment: LC payment requires forex allocation and must precede payment review (current status: %s)", lc.Status)
		}
		if strings.TrimSpace(shipmentID) == "" || paymentID != "PAY-"+shipmentID {
			return fmt.Errorf("InitiatePayment: LC payment must use the canonical PAY-<shipmentID> link")
		}
		shipment, err := c.ReadShipment(ctx, shipmentID)
		if err != nil {
			return fmt.Errorf("InitiatePayment: failed to read shipment %s: %w", shipmentID, err)
		}
		if shipment.Status != "DELIVERED" || shipment.ContractID != contractID || shipment.ExporterID != exporterID {
			return fmt.Errorf("InitiatePayment: linked shipment %s must be DELIVERED and match the LC payment contract/exporter", shipmentID)
		}
		if lc.ShipmentID != "" && lc.ShipmentID != shipmentID {
			return fmt.Errorf("InitiatePayment: shipment %s does not match linked LC shipment %s", shipmentID, lc.ShipmentID)
		}

	case "CAD":
		// CAD requires completed shipment with B/L
		// Note: We'll validate this by checking if documents include B/L
		fmt.Printf("✓ CAD method: Will require B/L in documents submission\n")

	case "TT_ADVANCE", "ADVANCE":
		// No LC required for advance methods
		fmt.Printf("✓ %s method: No LC prerequisite required\n", paymentMethod)

	case "TT_POST":
		// Post-payment TT: Shipment should be completed first
		fmt.Printf("✓ TT_POST method: Should have completed shipment\n")
	}

	// ==================== AUTO-MAPPING FROM LC ====================
	if lcExists {
		// AUTO-MAP: Amount from LC if not provided
		amount, parseErr := strconv.ParseFloat(amountStr, 64)
		if parseErr != nil || amount == 0 || amount == 1 {
			amount = lc.Amount
			amountStr = fmt.Sprintf("%f", amount)
			fmt.Printf("InitiatePayment: Auto-mapped amount from LC: %f\n", amount)
		}
		// AUTO-MAP: Currency from LC if not provided
		if currency == "" || currency == "AUTO" {
			currency = lc.Currency
			fmt.Printf("InitiatePayment: Auto-mapped currency from LC: %s\n", currency)
		}
		// AUTO-MAP: Exporter ID from LC if not provided
		if exporterID == "" || exporterID == "AUTO" {
			exporterID = lc.ExporterID
			fmt.Printf("InitiatePayment: Auto-mapped exporterID from LC: %s\n", exporterID)
		}
		// AUTO-MAP: Contract ID from LC if not provided
		if contractID == "" || contractID == "AUTO" {
			contractID = lc.ContractID
			fmt.Printf("InitiatePayment: Auto-mapped contractID from LC: %s\n", contractID)
		}
		// AUTO-MAP: Beneficiary name from LC if not provided
		if beneficiaryName == "" || beneficiaryName == "AUTO" {
			beneficiaryName = lc.Beneficiary
			fmt.Printf("InitiatePayment: Auto-mapped beneficiaryName from LC: %s\n", beneficiaryName)
		}
		// AUTO-MAP: Beneficiary bank from LC if not provided
		if receivingBank == "" || receivingBank == "AUTO" {
			receivingBank = lc.AdvisingBank
			fmt.Printf("InitiatePayment: Auto-mapped receivingBank from LC: %s\n", receivingBank)
		}
	}

	amount, err := strconv.ParseFloat(amountStr, 64)
	if err != nil {
		return fmt.Errorf("InitiatePayment: invalid amount: %w", err)
	}

	// VALIDATION: Amount
	if err := ValidateAmount(amount, "amount"); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}
	if paymentMethod == "LC" && amount > lc.Amount {
		return fmt.Errorf("InitiatePayment: payment amount %.2f exceeds linked LC amount %.2f", amount, lc.Amount)
	}
	if paymentMethod == "LC" {
		forexKey := "FOREX_FOREX_" + lcID + "_REQUEST"
		forexJSON, err := ctx.GetStub().GetState(forexKey)
		if err != nil {
			return fmt.Errorf("InitiatePayment: failed to read linked forex allocation: %w", err)
		}
		if forexJSON == nil {
			return fmt.Errorf("InitiatePayment: an allocated NBE forex record is required before payment initiation")
		}
		var forex ForexAllocation
		if err := json.Unmarshal(forexJSON, &forex); err != nil {
			return fmt.Errorf("InitiatePayment: failed to decode linked forex allocation: %w", err)
		}
		if forex.Status != "ALLOCATED" || forex.LCID != lcID || forex.ContractID != contractID || forex.ExporterID != exporterID {
			return fmt.Errorf("InitiatePayment: linked forex allocation must be ALLOCATED for this LC, contract, and exporter")
		}
		if !strings.EqualFold(forex.Currency, currency) || forex.AllocatedAmount+0.01 < amount {
			return fmt.Errorf("InitiatePayment: linked forex allocation currency or amount does not cover this payment")
		}
	}

	// VALIDATION: Currency
	if err := ValidateCurrency(currency); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}

	// VALIDATION: Required fields
	if err := ValidateNonEmptyString(receivingBank, "receivingBank", MaxStringLen); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}
	if err := ValidateNonEmptyString(beneficiaryAccount, "beneficiaryAccount", MaxIDLen); err != nil {
		return fmt.Errorf("InitiatePayment: %w", err)
	}

	// Check if payment already exists
	existingPayment, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("InitiatePayment: failed to read payment %s: %w", paymentID, err)
	}
	if existingPayment != nil {
		return fmt.Errorf("InitiatePayment: payment %s already exists", paymentID)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// ==================== GET PAYMENT METHOD METADATA ====================
	riskProfile, bankGuarantee, ucp600, urc522 := getPaymentMethodMetadata(paymentMethod)

	// ==================== DETERMINE INITIAL STATUS ====================
	var initialStatus string
	var documentControl string

	switch paymentMethod {
	case "LC":
		initialStatus = "PENDING"
		documentControl = "EXPORTER_BANK" // Bank will control documents
	case "CAD":
		initialStatus = "PENDING"
		documentControl = "EXPORTER_BANK" // Bank holds until payment
	case "TT_ADVANCE", "ADVANCE":
		initialStatus = "PENDING"  // Will move to ADVANCE_REQUESTED or PROFORMA_ISSUED
		documentControl = "DIRECT" // No bank control
	case "TT_POST":
		initialStatus = "PENDING"
		documentControl = "DIRECT" // Sent directly to buyer
	default:
		initialStatus = "PENDING"
		documentControl = "EXPORTER_BANK"
	}

	payment := PaymentSettlement{
		PaymentID:          paymentID,
		ContractID:         contractID,
		ExporterID:         exporterID,
		LCID:               lcID,
		Amount:             amount,
		Currency:           currency,
		ReceivingBank:      receivingBank,
		ReceivingBankBIC:   receivingBankBIC,
		BeneficiaryName:    beneficiaryName,
		BeneficiaryAccount: beneficiaryAccount,
		PaymentMethod:      paymentMethod,
		ShipmentID:         shipmentID,
		Status:             initialStatus,
		InitiatedBy:        initiatorID, // ✅ RECORD WHO INITIATED
		Documents:          []string{},
		SWIFTDetails: SWIFTMessage{
			MessageType: "MT103", // Default, will be updated
			ReceiverBIC: receivingBankBIC,
			Status:      "PENDING",
		},
		CreatedAt: txTime,
		UpdatedAt: txTime,

		// Payment method-specific fields
		PaymentStage:     "FULL", // Default, will be updated for advance payments
		DocumentsHeldBy:  documentControl,
		RiskProfile:      riskProfile,
		BankGuarantee:    bankGuarantee,
		UCP600Compliance: ucp600,
		URC522Compliance: urc522,
	}

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "paymentId", OldValue: "", NewValue: paymentID, DataType: "string"},
		{FieldName: "contractId", OldValue: "", NewValue: contractID, DataType: "string"},
		{FieldName: "lcId", OldValue: "", NewValue: lcID, DataType: "string"},
		{FieldName: "amount", OldValue: "", NewValue: fmt.Sprintf("%.2f", amount), DataType: "number"},
		{FieldName: "paymentMethod", OldValue: "", NewValue: paymentMethod, DataType: "string"},
		{FieldName: "status", OldValue: "", NewValue: initialStatus, DataType: "string"},
		{FieldName: "riskProfile", OldValue: "", NewValue: riskProfile, DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    ucp600,
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: fmt.Sprintf("Payment initiated with method %s (risk: %s, bank guarantee: %v)",
			paymentMethod, riskProfile, bankGuarantee),
	}

	err = c.CreateAuditLog(ctx, "CREATE", "PAYMENT", paymentID, "", initialStatus, changes,
		fmt.Sprintf("Payment initiated by exporter with method: %s", paymentMethod), compliance)
	if err != nil {
		return fmt.Errorf("InitiatePayment: failed to create audit log: %w", err)
	}

	fmt.Printf("InitiatePayment: Payment created with method %s (risk: %s, guarantee: %v)\n",
		paymentMethod, riskProfile, bankGuarantee)
	return nil
}

// SubmitPaymentDocuments - Exporter submits shipping documents
func (c *CoffeeContract) SubmitPaymentDocuments(ctx contractapi.TransactionContextInterface,
	paymentID string, documents []string) error {

	// ✅ CAPTURE MSP IDENTITY of document submitter
	submitterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get submitter MSP ID: %w", err)
	}
	if submitterMSP != "ECTAMSP" && submitterMSP != "BanksMSP" {
		return fmt.Errorf("SubmitPaymentDocuments: unauthorized - only ECTAMSP exporters or BanksMSP officers may submit payment documents, got: %s", submitterMSP)
	}

	submitterID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		submitterID = submitterMSP // Fallback
	}

	log.Printf("Payment documents for %s submitted by: %s (MSP: %s)", paymentID, submitterID, submitterMSP)

	// VALIDATION: ID
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("SubmitPaymentDocuments: %w", err)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("SubmitPaymentDocuments: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("SubmitPaymentDocuments: payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	previousStatus := payment.Status
	if previousStatus != "PENDING" && !(previousStatus == "REJECTED" && payment.DocumentReviewRejected) {
		return fmt.Errorf("SubmitPaymentDocuments: documents cannot be submitted for payment %s, current status: %s", paymentID, payment.Status)
	}
	if len(documents) == 0 {
		return fmt.Errorf("SubmitPaymentDocuments: at least one linked payment document is required")
	}
	if payment.LCID != "" || strings.EqualFold(payment.PaymentMethod, "LC") {
		if submitterMSP != "ECTAMSP" {
			return fmt.Errorf("SubmitPaymentDocuments: LC payment documents must be submitted by the exporter")
		}
		if payment.LCID == "" || strings.TrimSpace(payment.ShipmentID) == "" || paymentID != "PAY-"+payment.ShipmentID {
			return fmt.Errorf("SubmitPaymentDocuments: LC documents require the canonical exporter shipment payment link")
		}
		shipment, err := c.ReadShipment(ctx, payment.ShipmentID)
		if err != nil {
			return fmt.Errorf("SubmitPaymentDocuments: failed to read linked shipment %s: %w", payment.ShipmentID, err)
		}
		if shipment.Status != "DELIVERED" || shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
			return fmt.Errorf("SubmitPaymentDocuments: linked shipment %s must be DELIVERED and match the payment", payment.ShipmentID)
		}
		lcJSON, err := ctx.GetStub().GetState("LC_" + payment.LCID)
		if err != nil {
			return fmt.Errorf("SubmitPaymentDocuments: failed to read linked LC %s: %w", payment.LCID, err)
		}
		if lcJSON == nil {
			return fmt.Errorf("SubmitPaymentDocuments: linked LC %s does not exist", payment.LCID)
		}
		var lc LetterOfCredit
		if err := json.Unmarshal(lcJSON, &lc); err != nil {
			return fmt.Errorf("SubmitPaymentDocuments: failed to decode linked LC: %w", err)
		}
		if lc.Status != "FOREX_ALLOCATED" || lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID ||
			(lc.ShipmentID != "" && lc.ShipmentID != payment.ShipmentID) {
			return fmt.Errorf("SubmitPaymentDocuments: linked LC must be forex allocated and match the shipment, contract, and exporter")
		}
		forexJSON, err := ctx.GetStub().GetState("FOREX_FOREX_" + payment.LCID + "_REQUEST")
		if err != nil {
			return fmt.Errorf("SubmitPaymentDocuments: failed to read linked forex allocation: %w", err)
		}
		if forexJSON == nil {
			return fmt.Errorf("SubmitPaymentDocuments: allocated NBE forex record is required before document submission")
		}
		var forex ForexAllocation
		if err := json.Unmarshal(forexJSON, &forex); err != nil {
			return fmt.Errorf("SubmitPaymentDocuments: failed to decode linked forex allocation: %w", err)
		}
		if forex.Status != "ALLOCATED" || forex.LCID != payment.LCID || forex.ContractID != payment.ContractID ||
			forex.ExporterID != payment.ExporterID || !strings.EqualFold(forex.Currency, payment.Currency) || forex.AllocatedAmount+0.01 < payment.Amount {
			return fmt.Errorf("SubmitPaymentDocuments: linked forex allocation does not match or cover this payment")
		}
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.Status = "DOCUMENTS_SUBMITTED"
	payment.Documents = documents
	payment.DocumentsSubmittedBy = submitterID // ✅ RECORD WHO SUBMITTED
	payment.DocumentsSubmittedAt = txTime.Format(time.RFC3339Nano)
	payment.DocumentsReviewedAt = ""
	// A resubmission starts a new examination cycle. Keep the last rejection
	// reason and actor on the payment for review history, while clearing the
	// marker that allows another resubmission until the bank rejects this cycle.
	payment.DocumentReviewRejected = false
	payment.VerifiedBy = ""
	payment.VerifiedByID = ""
	payment.Comments = ""
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: previousStatus, NewValue: "DOCUMENTS_SUBMITTED", DataType: "string"},
		{FieldName: "documents", OldValue: "[]", NewValue: fmt.Sprintf("%d documents", len(documents)), DataType: "array"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    true, // Documentary credit requires document submission
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: "Payment documents submitted for bank verification per UCP 600 Article 14",
	}

	err = c.CreateAuditLog(ctx, "SUBMIT", "PAYMENT", paymentID, previousStatus, "DOCUMENTS_SUBMITTED",
		changes, "Payment documents submitted by exporter", compliance)
	if err != nil {
		return fmt.Errorf("SubmitPaymentDocuments: failed to create audit log: %w", err)
	}

	return nil
}

// RejectPaymentDocuments - Bank rejects the current submitted document set.
// This dedicated transition preserves the decision on-ledger and lets only a
// document-review rejection be corrected and resubmitted by the exporter.
func (c *CoffeeContract) RejectPaymentDocuments(ctx contractapi.TransactionContextInterface,
	paymentID, rejectionReason string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to get bank MSP ID: %w", err)
	}
	if actorMSP != "BanksMSP" {
		return fmt.Errorf("RejectPaymentDocuments: unauthorized - only BanksMSP can reject payment documents, got: %s", actorMSP)
	}
	actorID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		actorID = actorMSP
	}
	rejectionReason = strings.TrimSpace(rejectionReason)
	if len(rejectionReason) < 10 || len(rejectionReason) > 2000 {
		return fmt.Errorf("RejectPaymentDocuments: rejection reason must be between 10 and 2000 characters")
	}
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("RejectPaymentDocuments: %w", err)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("RejectPaymentDocuments: payment %s does not exist", paymentID)
	}
	var payment PaymentSettlement
	if err := json.Unmarshal(paymentJSON, &payment); err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to unmarshal payment: %w", err)
	}
	if payment.Status != "DOCUMENTS_SUBMITTED" {
		return fmt.Errorf("RejectPaymentDocuments: payment %s documents cannot be rejected, current status: %s", paymentID, payment.Status)
	}
	if len(payment.Documents) == 0 {
		return fmt.Errorf("RejectPaymentDocuments: payment %s has no submitted documents", paymentID)
	}

	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to read transaction timestamp: %w", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()
	oldStatus := payment.Status
	payment.Status = "REJECTED"
	payment.DocumentReviewRejected = true
	payment.DocumentsReviewedAt = txTime.Format(time.RFC3339Nano)
	payment.DocumentRejectionReason = rejectionReason
	payment.DocumentRejectedBy = actorID
	payment.DocumentRejectedByMSP = actorMSP
	payment.DocumentRejectedAt = txTime.Format(time.RFC3339)
	payment.RejectedBy = actorID
	payment.RejectedByMSP = actorMSP
	payment.LastUpdatedBy = actorID
	payment.LastUpdatedByMSP = actorMSP
	payment.Comments = rejectionReason
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to save payment: %w", err)
	}
	changes := []FieldChange{
		{FieldName: "status", OldValue: oldStatus, NewValue: "REJECTED", DataType: "string"},
		{FieldName: "documentRejectionReason", OldValue: "", NewValue: rejectionReason, DataType: "string"},
		{FieldName: "documentRejectedBy", OldValue: "", NewValue: actorID, DataType: "string"},
	}
	if err := c.CreateAuditLog(ctx, "REJECT_DOCUMENTS", "PAYMENT", paymentID, oldStatus, "REJECTED",
		changes, "Payment documents rejected: "+rejectionReason, ComplianceMetadata{UCP600Check: true}); err != nil {
		return fmt.Errorf("RejectPaymentDocuments: failed to create audit log: %w", err)
	}
	event, _ := json.Marshal(map[string]interface{}{
		"paymentID":  paymentID,
		"status":     "REJECTED",
		"reason":     rejectionReason,
		"rejectedBy": actorID,
		"timestamp":  txTime.Format(time.RFC3339),
	})
	ctx.GetStub().SetEvent("PaymentDocumentsRejected", event)
	return nil
}

// VerifyPaymentDocuments - Bank verifies documents
func (c *CoffeeContract) VerifyPaymentDocuments(ctx contractapi.TransactionContextInterface,
	paymentID, verifiedBy, comments string) error {

	// ✅ CAPTURE MSP IDENTITY of verifier (X.509 certificate - full cryptographic proof)
	verifierMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get verifier MSP ID: %w", err)
	}

	verifierID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		verifierID = verifierMSP // Fallback
	}

	// Enforce the bank role on-ledger as well as at the API boundary.
	if verifierMSP != "BanksMSP" {
		return fmt.Errorf("VerifyPaymentDocuments: unauthorized - only BanksMSP can verify payment documents, got: %s", verifierMSP)
	}

	log.Printf("Payment documents for %s verified by: %s (MSP: %s)", paymentID, verifierID, verifierMSP)

	// VALIDATION: IDs and required fields
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("VerifyPaymentDocuments: %w", err)
	}
	if err := ValidateNonEmptyString(verifiedBy, "verifiedBy", MaxStringLen); err != nil {
		return fmt.Errorf("VerifyPaymentDocuments: %w", err)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("VerifyPaymentDocuments: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("VerifyPaymentDocuments: payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	if payment.Status != "DOCUMENTS_SUBMITTED" {
		return fmt.Errorf("VerifyPaymentDocuments: documents cannot be verified for payment %s, current status: %s", paymentID, payment.Status)
	}
	if len(payment.Documents) == 0 {
		return fmt.Errorf("VerifyPaymentDocuments: payment %s has no submitted documents", paymentID)
	}

	var linkedLC *LetterOfCredit
	if payment.LCID != "" {
		lcJSON, err := ctx.GetStub().GetState("LC_" + payment.LCID)
		if err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to read LC %s: %w", payment.LCID, err)
		}
		if lcJSON == nil {
			return fmt.Errorf("VerifyPaymentDocuments: linked LC %s does not exist", payment.LCID)
		}
		var lc LetterOfCredit
		if err := json.Unmarshal(lcJSON, &lc); err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to unmarshal linked LC: %w", err)
		}
		if lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID {
			return fmt.Errorf("VerifyPaymentDocuments: payment %s contract/exporter does not match linked LC %s", paymentID, payment.LCID)
		}
		if strings.TrimSpace(payment.ShipmentID) == "" || paymentID != "PAY-"+payment.ShipmentID {
			return fmt.Errorf("VerifyPaymentDocuments: LC payment %s must use the canonical exporter shipment link", paymentID)
		}
		shipment, err := c.ReadShipment(ctx, payment.ShipmentID)
		if err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to read linked shipment %s: %w", payment.ShipmentID, err)
		}
		if shipment.Status != "DELIVERED" || shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
			return fmt.Errorf("VerifyPaymentDocuments: linked shipment %s must be DELIVERED and match the payment contract/exporter", payment.ShipmentID)
		}
		if lc.ShipmentID != "" && lc.ShipmentID != payment.ShipmentID {
			return fmt.Errorf("VerifyPaymentDocuments: payment shipment %s does not match LC shipment %s", payment.ShipmentID, lc.ShipmentID)
		}
		if lc.Status != "FOREX_ALLOCATED" {
			return fmt.Errorf("VerifyPaymentDocuments: linked LC %s must be FOREX_ALLOCATED before the first payment-document review, current status: %s", payment.LCID, lc.Status)
		}
		linkedLC = &lc
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.Status = "VERIFIED"
	payment.DocumentReviewRejected = false
	payment.DocumentsReviewedAt = txTime.Format(time.RFC3339Nano)
	payment.VerifiedBy = verifiedBy
	payment.VerifiedByID = verifierID // ✅ RECORD X.509 CERTIFICATE (full cryptographic proof)
	payment.Comments = comments
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	// The payment document review is the bank's examination step for this
	// shipment. Advance the linked LC in the same Fabric transaction so the
	// release queue, payment, and LC cannot disagree about readiness.
	if linkedLC != nil {
		oldLCStatus := linkedLC.Status
		linkedLC.Status = "UTILIZED"
		linkedLC.ShipmentID = payment.ShipmentID
		if oldLCStatus == "FOREX_ALLOCATED" || len(linkedLC.Documents) == 0 {
			linkedLC.Documents = append([]string(nil), payment.Documents...)
		} else {
			seen := make(map[string]bool, len(linkedLC.Documents))
			for _, documentID := range linkedLC.Documents {
				seen[documentID] = true
			}
			for _, documentID := range payment.Documents {
				if !seen[documentID] {
					linkedLC.Documents = append(linkedLC.Documents, documentID)
					seen[documentID] = true
				}
			}
		}
		linkedLC.UtilizationDate = txTime.Format(time.RFC3339)
		linkedLC.UpdatedAt = txTime
		lcJSON, err := json.Marshal(linkedLC)
		if err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to marshal linked LC: %w", err)
		}
		if err := ctx.GetStub().PutState("LC_"+payment.LCID, lcJSON); err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to advance linked LC %s: %w", payment.LCID, err)
		}
		lcChanges := []FieldChange{
			{FieldName: "status", OldValue: oldLCStatus, NewValue: "UTILIZED", DataType: "string"},
			{FieldName: "documents", OldValue: "", NewValue: fmt.Sprintf("%d verified payment documents", len(payment.Documents)), DataType: "array"},
		}
		if err := c.CreateAuditLog(ctx, "EXAMINE_PAYMENT_DOCUMENTS", "LC", payment.LCID, oldLCStatus, "UTILIZED",
			lcChanges, fmt.Sprintf("Payment %s documents verified by bank", paymentID), ComplianceMetadata{UCP600Check: true}); err != nil {
			return fmt.Errorf("VerifyPaymentDocuments: failed to create linked LC audit log: %w", err)
		}
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: "DOCUMENTS_SUBMITTED", NewValue: "VERIFIED", DataType: "string"},
		{FieldName: "verifiedBy", OldValue: "", NewValue: verifiedBy, DataType: "string"},
		{FieldName: "comments", OldValue: "", NewValue: comments, DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    true, // Document verification is UCP 600 requirement
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: "Payment documents verified by bank per UCP 600 Article 14-15, ready for settlement",
	}

	err = c.CreateAuditLog(ctx, "VERIFY", "PAYMENT", paymentID, "DOCUMENTS_SUBMITTED", "VERIFIED",
		changes, "Payment documents verified: "+comments, compliance)
	if err != nil {
		return fmt.Errorf("VerifyPaymentDocuments: failed to create audit log: %w", err)
	}

	return nil
}

// SettlePayment - Bank records SWIFT payment settlement with NBE retention
// AUTO-MAPS: Retention rate from forex allocation, exchange rate from forex
func (c *CoffeeContract) SettlePayment(ctx contractapi.TransactionContextInterface,
	paymentID, exchangeRateStr, retentionRateStr, payingBank, payingBankBIC,
	swiftReference, nbeApprovalRef string) error {

	// ✅ CAPTURE MSP IDENTITY of settler (X.509 certificate - full cryptographic proof)
	settlerMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get settler MSP ID: %w", err)
	}

	settlerID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		settlerID = settlerMSP // Fallback
	}

	// ✅ CRITICAL: Only Banks can settle payments - STRICT ENFORCEMENT
	if settlerMSP != "BanksMSP" {
		log.Printf("ERROR: Unauthorized payment settlement attempt by MSP: %s", settlerMSP)
		return fmt.Errorf("SettlePayment: unauthorized - only BanksMSP can settle payments (attempted by: %s)", settlerMSP)
	}

	log.Printf("Payment %s settled by: %s (MSP: %s)", paymentID, settlerID, settlerMSP)

	// VALIDATION: IDs and required fields
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}
	if err := ValidateNonEmptyString(payingBank, "payingBank", MaxStringLen); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}
	if err := ValidateBICCode(payingBankBIC); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}
	if err := ValidateNonEmptyString(swiftReference, "swiftReference", MaxIDLen); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("SettlePayment: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("SettlePayment: payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	if payment.Status != "SWIFT_RECEIVED" && payment.Status != "VERIFIED" {
		return fmt.Errorf("SettlePayment: payment %s cannot be settled, current status: %s", paymentID, payment.Status)
	}

	// LC-backed payments must pass the bank's release step before settlement.
	// Check the linked LC before writing either record so the payment and LC
	// cannot finish in contradictory states.
	var settlementLC *LetterOfCredit
	var settlementForex *ForexAllocation
	if payment.LCID != "" {
		lcJSON, err := ctx.GetStub().GetState("LC_" + payment.LCID)
		if err != nil {
			return fmt.Errorf("SettlePayment: failed to read linked LC %s: %w", payment.LCID, err)
		}
		if lcJSON == nil {
			return fmt.Errorf("SettlePayment: linked LC %s does not exist", payment.LCID)
		}
		var lc LetterOfCredit
		if err := json.Unmarshal(lcJSON, &lc); err != nil {
			return fmt.Errorf("SettlePayment: failed to unmarshal linked LC %s: %w", payment.LCID, err)
		}
		if lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID {
			return fmt.Errorf("SettlePayment: payment %s contract/exporter does not match linked LC %s", paymentID, payment.LCID)
		}
		if lc.Status != "PAYMENT_RELEASED" {
			return fmt.Errorf("SettlePayment: linked LC %s must be PAYMENT_RELEASED before settlement, current status: %s", payment.LCID, lc.Status)
		}
		if strings.TrimSpace(payment.ShipmentID) == "" {
			return fmt.Errorf("SettlePayment: LC-backed payment %s is not linked to a shipment", paymentID)
		}
		if paymentID != "PAY-"+payment.ShipmentID {
			return fmt.Errorf("SettlePayment: payment %s does not use the canonical ID for shipment %s", paymentID, payment.ShipmentID)
		}
		shipment, err := c.ReadShipment(ctx, payment.ShipmentID)
		if err != nil {
			return fmt.Errorf("SettlePayment: failed to read linked shipment %s: %w", payment.ShipmentID, err)
		}
		if shipment.Status != "DELIVERED" || shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
			return fmt.Errorf("SettlePayment: linked shipment %s must be DELIVERED and match the payment contract/exporter", payment.ShipmentID)
		}
		if lc.ShipmentID != payment.ShipmentID {
			return fmt.Errorf("SettlePayment: LC shipment %s does not match payment shipment %s", lc.ShipmentID, payment.ShipmentID)
		}
		settlementLC = &lc
	}

	// An LC-backed payment settles only against the exact linked MT103 that
	// matches the payment terms and has completed the SWIFT lifecycle. An old
	// rejected message must not block a corrected replacement, while an
	// unrelated settled message must never satisfy this payment's gate.
	swiftMessages, err := c.QuerySWIFTMessagesByPayment(ctx, paymentID)
	if err != nil {
		return fmt.Errorf("SettlePayment: failed to verify linked SWIFT messages: %w", err)
	}
	if payment.LCID != "" && len(swiftMessages) == 0 {
		return fmt.Errorf("SettlePayment: LC-backed payment requires a linked settled MT103 record; payment status alone is not sufficient")
	}
	if payment.LCID != "" {
		var activeMT103s []*SWIFTMessageEnhanced
		for _, message := range swiftMessages {
			if message == nil ||
				!strings.EqualFold(strings.TrimSpace(message.LinkedPaymentID), paymentID) ||
				!strings.EqualFold(strings.TrimSpace(message.MessageType), MT103_SINGLE_CUSTOMER_CREDIT) {
				continue
			}
			if message.Status == SWIFT_STATUS_REJECTED || message.Status == SWIFT_STATUS_CANCELLED || message.Status == SWIFT_STATUS_FAILED {
				continue
			}
			activeMT103s = append(activeMT103s, message)
		}
		if len(activeMT103s) != 1 {
			return fmt.Errorf("SettlePayment: payment %s must have exactly one active linked MT103; found %d", paymentID, len(activeMT103s))
		}
		message := activeMT103s[0]
		if !strings.EqualFold(strings.TrimSpace(message.LinkedLCID), strings.TrimSpace(payment.LCID)) {
			return fmt.Errorf("SettlePayment: MT103 %s is not linked to LC %s", message.MessageID, payment.LCID)
		}
		if !strings.EqualFold(strings.TrimSpace(message.SWIFTReference), strings.TrimSpace(swiftReference)) {
			return fmt.Errorf("SettlePayment: SWIFT reference does not match the single active MT103 linked to payment %s", paymentID)
		}
		if err := c.validateReleasedLCMT103(ctx, message, &payment); err != nil {
			return fmt.Errorf("SettlePayment: %w", err)
		}
		if math.Abs(message.Amount-payment.Amount) > 0.01 || !strings.EqualFold(strings.TrimSpace(message.Currency), strings.TrimSpace(payment.Currency)) {
			return fmt.Errorf("SettlePayment: linked MT103 %s amount/currency does not match payment %s", message.MessageID, paymentID)
		}
		if message.Status != SWIFT_STATUS_SETTLED {
			return fmt.Errorf("SettlePayment: linked MT103 %s must be SETTLED before payment settlement, current status: %s", message.MessageID, message.Status)
		}
	} else if len(swiftMessages) > 0 {
		hasSettledMessage := false
		for _, message := range swiftMessages {
			if message == nil {
				continue
			}
			if !strings.EqualFold(strings.TrimSpace(message.LinkedPaymentID), paymentID) {
				continue
			}
			if !strings.EqualFold(strings.TrimSpace(message.MessageType), MT103_SINGLE_CUSTOMER_CREDIT) {
				continue
			}
			if !strings.EqualFold(strings.TrimSpace(message.SWIFTReference), strings.TrimSpace(swiftReference)) {
				continue
			}
			if payment.LCID != "" && !strings.EqualFold(strings.TrimSpace(message.LinkedLCID), strings.TrimSpace(payment.LCID)) {
				continue
			}
			if payment.LCID != "" {
				if err := c.validateReleasedLCMT103(ctx, message, &payment); err != nil {
					return fmt.Errorf("SettlePayment: %w", err)
				}
			}
			if math.Abs(message.Amount-payment.Amount) > 0.01 || !strings.EqualFold(strings.TrimSpace(message.Currency), strings.TrimSpace(payment.Currency)) {
				return fmt.Errorf("SettlePayment: linked MT103 %s amount/currency does not match payment %s", message.MessageID, paymentID)
			}
			if message.Status == SWIFT_STATUS_REJECTED {
				return fmt.Errorf("SettlePayment: MT103 %s for reference %s is REJECTED", message.MessageID, swiftReference)
			}
			if message.Status == SWIFT_STATUS_SETTLED {
				hasSettledMessage = true
			}
		}
		if !hasSettledMessage {
			return fmt.Errorf("SettlePayment: a linked MT103 matching reference %s and the payment terms must be SETTLED before payment settlement", swiftReference)
		}
	} else if payment.LCID == "" {
		storedReference := strings.TrimSpace(payment.SWIFTDetails.SWIFTReference)
		if payment.SWIFTDetails.Status != "RECEIVED" && payment.SWIFTDetails.Status != "SETTLED" {
			return fmt.Errorf("SettlePayment: payment requires a received SWIFT transfer before settlement")
		} else if !strings.EqualFold(storedReference, strings.TrimSpace(swiftReference)) {
			return fmt.Errorf("SettlePayment: SWIFT reference does not match the reference recorded on the payment")
		}
	}

	// LC settlement terms come from the linked, allocated NBE forex record.
	// Caller-supplied rates are checked for stale UI values, but never used
	// as the authority for the settlement calculation.
	providedExchangeRate, exchangeRateErr := strconv.ParseFloat(exchangeRateStr, 64)
	providedRetentionRate, retentionRateErr := strconv.ParseFloat(retentionRateStr, 64)
	var exchangeRate, retentionRate float64
	if payment.LCID != "" {
		forexID := "FOREX_" + payment.LCID + "_REQUEST"
		forexJSON, err := ctx.GetStub().GetState("FOREX_" + forexID)
		if err != nil {
			return fmt.Errorf("SettlePayment: failed to read the NBE forex allocation for LC %s: %w", payment.LCID, err)
		}
		if forexJSON == nil {
			return fmt.Errorf("SettlePayment: no allocated NBE forex record exists for LC %s", payment.LCID)
		}
		var forex ForexAllocation
		if err := json.Unmarshal(forexJSON, &forex); err != nil {
			return fmt.Errorf("SettlePayment: failed to decode forex allocation %s: %w", forexID, err)
		}
		if forex.LCID != payment.LCID || forex.ContractID != payment.ContractID || forex.ExporterID != payment.ExporterID {
			return fmt.Errorf("SettlePayment: forex allocation %s is not linked to payment %s", forexID, paymentID)
		}
		if forex.Status != "ALLOCATED" {
			return fmt.Errorf("SettlePayment: LC forex must remain ALLOCATED until the linked MT103 and bank settlement complete, current status: %s", forex.Status)
		}
		if strings.TrimSpace(forex.ExchangeRateID) == "" || strings.TrimSpace(forex.RetentionPolicyID) == "" {
			return fmt.Errorf("SettlePayment: forex allocation is missing its NBE rate or retention-policy snapshot reference")
		}
		if !strings.EqualFold(strings.TrimSpace(forex.Currency), strings.TrimSpace(payment.Currency)) {
			return fmt.Errorf("SettlePayment: forex currency %s does not match payment currency %s", forex.Currency, payment.Currency)
		}
		if forex.AllocatedAmount+0.01 < payment.Amount {
			return fmt.Errorf("SettlePayment: forex allocation %.2f is less than payment amount %.2f", forex.AllocatedAmount, payment.Amount)
		}
		if strings.TrimSpace(forex.NBEApprovalRef) == "" || !strings.EqualFold(strings.TrimSpace(forex.NBEApprovalRef), strings.TrimSpace(nbeApprovalRef)) {
			return fmt.Errorf("SettlePayment: NBE approval reference does not match the linked forex allocation")
		}
		if forex.RetentionPolicyID != "" {
			policyJSON, err := ctx.GetStub().GetState("POLICY_" + forex.RetentionPolicyID)
			if err != nil {
				return fmt.Errorf("SettlePayment: failed to read the NBE policy snapshot %s: %w", forex.RetentionPolicyID, err)
			}
			if policyJSON == nil {
				return fmt.Errorf("SettlePayment: NBE policy snapshot %s does not exist", forex.RetentionPolicyID)
			}
			var policy RetentionPolicy
			if err := json.Unmarshal(policyJSON, &policy); err != nil {
				return fmt.Errorf("SettlePayment: failed to decode NBE policy snapshot %s: %w", forex.RetentionPolicyID, err)
			}
			if policy.CommodityType != "COFFEE" || math.Abs(policy.RetentionRate-forex.RetentionRate) > 0.0001 {
				return fmt.Errorf("SettlePayment: NBE policy snapshot %s does not match the allocated retention terms", forex.RetentionPolicyID)
			}
		}
		if forex.ExchangeRateID != "" {
			rateJSON, err := ctx.GetStub().GetState("RATE_" + forex.ExchangeRateID)
			if err != nil {
				return fmt.Errorf("SettlePayment: failed to read allocated NBE rate snapshot %s: %w", forex.ExchangeRateID, err)
			}
			if rateJSON == nil {
				return fmt.Errorf("SettlePayment: allocated NBE rate snapshot %s does not exist", forex.ExchangeRateID)
			}
			var rate ExchangeRate
			if err := json.Unmarshal(rateJSON, &rate); err != nil {
				return fmt.Errorf("SettlePayment: failed to decode allocated NBE rate snapshot: %w", err)
			}
			if !strings.EqualFold(rate.Currency, forex.Currency) || math.Abs(rate.MidRate-forex.ExchangeRate) > 0.0001 {
				return fmt.Errorf("SettlePayment: allocated NBE rate snapshot does not match the settlement currency and rate")
			}
		}
		exchangeRate = forex.ExchangeRate
		retentionRate = forex.RetentionRate
		settlementForex = &forex
		if exchangeRateErr == nil && providedExchangeRate > 0 && math.Abs(providedExchangeRate-exchangeRate) > 0.0001 {
			return fmt.Errorf("SettlePayment: submitted exchange rate %.4f does not match the linked forex rate %.4f", providedExchangeRate, exchangeRate)
		}
		if retentionRateErr == nil && providedRetentionRate > 0 && math.Abs(providedRetentionRate-retentionRate) > 0.0001 {
			return fmt.Errorf("SettlePayment: submitted retention rate %.4f does not match the linked forex retention rate %.4f", providedRetentionRate, retentionRate)
		}
	} else {
		if exchangeRateErr != nil || retentionRateErr != nil {
			return fmt.Errorf("SettlePayment: valid exchange and retention rates are required for a payment without a linked LC forex allocation")
		}
		exchangeRate = providedExchangeRate
		retentionRate = providedRetentionRate
	}

	// VALIDATION: Retention rate percentage
	if err := ValidatePercentage(retentionRate, "retentionRate"); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}

	// VALIDATION: Exchange rate
	if err := ValidateExchangeRate(exchangeRate); err != nil {
		return fmt.Errorf("SettlePayment: %w", err)
	}

	// Calculate retention and conversion
	payment.RetentionRate = retentionRate
	payment.RetainedAmount = payment.Amount * (retentionRate / 100)
	payment.ConvertedAmount = payment.Amount - payment.RetainedAmount
	payment.ExchangeRate = exchangeRate
	payment.AmountBirr = payment.ConvertedAmount * exchangeRate

	// Capture previous status for audit
	previousStatus := payment.Status

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.Status = "SETTLED"
	payment.PayingBank = payingBank
	payment.PayingBankBIC = payingBankBIC
	payment.SettledBy = settlerID // ✅ RECORD X.509 CERTIFICATE (full cryptographic proof)
	payment.NBEApprovalRef = nbeApprovalRef
	payment.PaymentDate = txTime.Format(time.RFC3339)
	payment.UpdatedAt = txTime

	// Update SWIFT details
	payment.SWIFTDetails.SWIFTReference = swiftReference
	payment.SWIFTDetails.SenderBIC = payingBankBIC
	payment.SWIFTDetails.Status = "SETTLED"
	payment.SWIFTDetails.ValueDate = txTime.Format(time.RFC3339)

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	// CASCADE: advance the linked LC in the same transaction. A failed write
	// aborts both state changes; there is no best-effort payment-only settle.
	if settlementLC != nil {
		settlementLC.Status = "SETTLED"
		settlementLC.UpdatedAt = txTime
		lcJSON, err := json.Marshal(settlementLC)
		if err != nil {
			return fmt.Errorf("SettlePayment: failed to marshal linked LC %s: %w", payment.LCID, err)
		}
		if err := ctx.GetStub().PutState("LC_"+payment.LCID, lcJSON); err != nil {
			return fmt.Errorf("SettlePayment: failed to advance linked LC %s to SETTLED: %w", payment.LCID, err)
		}
		fmt.Printf("SettlePayment: LC %s advanced to SETTLED\n", payment.LCID)
	}
	if settlementForex != nil {
		oldForexStatus := settlementForex.Status
		settlementForex.Status = "UTILIZED"
		settlementForex.UtilizedAmount = payment.Amount
		settlementForex.UtilizationDate = txTime.Format(time.RFC3339Nano)
		settlementForex.UtilizedBy = settlerID
		settlementForex.UtilizedByMSP = settlerMSP
		settlementForex.UpdatedAt = txTime
		forexJSON, err := json.Marshal(settlementForex)
		if err != nil {
			return fmt.Errorf("SettlePayment: failed to marshal settled forex allocation %s: %w", settlementForex.ForexID, err)
		}
		forexKey := "FOREX_FOREX_" + payment.LCID + "_REQUEST"
		if err := ctx.GetStub().PutState(forexKey, forexJSON); err != nil {
			return fmt.Errorf("SettlePayment: failed to record LC forex utilization: %w", err)
		}
		if err := c.CreateAuditLog(ctx, "UTILIZE", "FOREX", settlementForex.ForexID, oldForexStatus, "UTILIZED", []FieldChange{
			{FieldName: "status", OldValue: oldForexStatus, NewValue: "UTILIZED", DataType: "string"},
			{FieldName: "utilizedAmount", OldValue: "", NewValue: fmt.Sprintf("%.2f", payment.Amount), DataType: "number"},
			{FieldName: "utilizationDate", OldValue: "", NewValue: txTime.Format(time.RFC3339Nano), DataType: "date"},
		}, fmt.Sprintf("LC forex utilized with settled payment %s after its linked MT103 settled", paymentID), ComplianceMetadata{NBECompliance: true, UCP600Check: true}); err != nil {
			return fmt.Errorf("SettlePayment: failed to record LC forex utilization audit: %w", err)
		}
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: previousStatus, NewValue: "SETTLED", DataType: "string"},
		{FieldName: "paymentDate", OldValue: "", NewValue: txTime.Format(time.RFC3339), DataType: "date"},
		{FieldName: "swiftReference", OldValue: "", NewValue: swiftReference, DataType: "string"},
		{FieldName: "exchangeRate", OldValue: "", NewValue: fmt.Sprintf("%.2f", exchangeRate), DataType: "number"},
		{FieldName: "retentionRate", OldValue: "", NewValue: fmt.Sprintf("%.0f%%", retentionRate), DataType: "number"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true, // NBE forex regulations and retention applied
		UCP600Check:    true,
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: fmt.Sprintf("Payment settled via SWIFT with %.0f%% NBE retention at rate %.2f", retentionRate, exchangeRate),
	}

	err = c.CreateAuditLog(ctx, "SETTLE", "PAYMENT", paymentID, previousStatus, "SETTLED",
		changes, fmt.Sprintf("Payment settled via SWIFT: %s", swiftReference), compliance)
	if err != nil {
		return fmt.Errorf("SettlePayment: failed to create audit log: %w", err)
	}

	fmt.Printf("SettlePayment: Payment settled with auto-mapped forex data\n")
	return nil
}

// ConfirmSettlement - Confirm a settled payment (settlement-confirmation step).
// CONFIRMED is a genuine post-SETTLED state, not a synonym for
// DOCUMENTS_RELEASED: it records that the settlement itself was verified
// (by the bank, by NBE, or as part of forex repatriation) while the
// documents may still be held. The LC validator table above gains
// SETTLED -> CONFIRMED and CONFIRMED -> DOCUMENTS_RELEASED so the generic
// UpdatePaymentStatus agrees; other methods treat CONFIRMED as terminal
// (their tables are untouched) and release documents via
// ReleaseDocumentsToBuyer, which accepts CONFIRMED.
// Called by PUT /payments/:paymentID/confirm with
// (paymentID, confirmedBy, confirmationType, remarks). The API connects as
// NBEMSP for NBE_APPROVAL and as BanksMSP otherwise; the chaincode
// enforces the same mapping.
func (c *CoffeeContract) ConfirmSettlement(ctx contractapi.TransactionContextInterface,
	paymentID, confirmedBy, confirmationType, remarks string) error {
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("ConfirmSettlement: %w", err)
	}
	if err := ValidateEnum(confirmationType,
		[]string{"BANK_VERIFICATION", "NBE_APPROVAL", "FOREX_REPATRIATION"}, "confirmationType"); err != nil {
		return fmt.Errorf("ConfirmSettlement: %w", err)
	}
	if err := ValidateNonEmptyString(confirmedBy, "confirmedBy", MaxStringLen); err != nil {
		return fmt.Errorf("ConfirmSettlement: %w", err)
	}

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ConfirmSettlement: failed to get MSP ID: %w", err)
	}
	// NBE confirmations must come from NBE; bank / repatriation
	// confirmations must come from a bank consortium member.
	if confirmationType == "NBE_APPROVAL" {
		if mspID != "NBEMSP" {
			return fmt.Errorf("ConfirmSettlement: NBE_APPROVAL confirmations require NBEMSP, got: %s", mspID)
		}
	} else if !isBankMSP(mspID) {
		return fmt.Errorf("ConfirmSettlement: %s confirmations require a bank member, got: %s", confirmationType, mspID)
	}
	confirmerID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		confirmerID = mspID // Fallback
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return fmt.Errorf("ConfirmSettlement: %w", err)
	}
	if payment.Status != "SETTLED" {
		return fmt.Errorf("ConfirmSettlement: only SETTLED payments can be confirmed, current status: %s", payment.Status)
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("ConfirmSettlement: failed to read Fabric transaction timestamp: %w", err)
	}

	previousStatus := payment.Status
	payment.Status = "CONFIRMED"
	payment.ConfirmedBy = confirmerID
	payment.ConfirmedByMSP = mspID
	payment.ConfirmationType = confirmationType
	payment.ConfirmationDate = txTime.Format(time.RFC3339)
	payment.ConfirmationRemarks = strings.TrimSpace(remarks)
	// Keep the caller-supplied confirmer name on record as well.
	payment.Comments = fmt.Sprintf("Settlement confirmed by %s (%s)", confirmedBy, confirmationType)
	payment.UpdatedAt = txTime

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("ConfirmSettlement: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("ConfirmSettlement: failed to save payment: %w", err)
	}

	event := map[string]interface{}{
		"eventType":        "SettlementConfirmed",
		"paymentID":        paymentID,
		"confirmationType": confirmationType,
		"confirmedBy":      confirmedBy,
		"timestamp":        txTime.Format(time.RFC3339),
	}
	eventJSON, _ := json.Marshal(event)
	ctx.GetStub().SetEvent("SettlementConfirmed", eventJSON)

	changes := []FieldChange{
		{FieldName: "status", OldValue: previousStatus, NewValue: "CONFIRMED", DataType: "string"},
		{FieldName: "confirmationType", OldValue: "", NewValue: confirmationType, DataType: "string"},
		{FieldName: "confirmedByMsp", OldValue: "", NewValue: mspID, DataType: "string"},
		{FieldName: "confirmationDate", OldValue: "", NewValue: payment.ConfirmationDate, DataType: "date"},
	}
	compliance := ComplianceMetadata{
		NBECompliance:  confirmationType == "NBE_APPROVAL" || confirmationType == "FOREX_REPATRIATION",
		ComplianceNote: fmt.Sprintf("Payment settlement confirmed (%s) by %s", confirmationType, mspID),
	}
	if err := c.CreateAuditLog(ctx, "CONFIRM", "PAYMENT", paymentID, previousStatus, "CONFIRMED", changes,
		fmt.Sprintf("Settlement confirmed by %s (%s)", confirmedBy, confirmationType), compliance); err != nil {
		return fmt.Errorf("ConfirmSettlement: failed to create audit log: %w", err)
	}
	return nil
}

// ConvertRetention - Convert the retained NBE policy share of a payment
// from USD to Birr (LEG3 M-5). The PaymentService.convertRetention
// caller existed with no chaincode function to call and no route to call
// it from, so RETENTION_CONVERTED was unreachable end to end. The
// retention machine itself lives in Postgres (retention_status); this
// records the conversion evidence on the ledger and refuses a second
// conversion. It is allowed only after NBE has confirmed the bank's
// on-ledger settlement, and the converted amount must match the exact
// settled retention amount.
func (c *CoffeeContract) ConvertRetention(ctx contractapi.TransactionContextInterface,
	paymentID, exchangeRateStr, amountBirrStr, convertedBy, conversionRef, conversionDate string) error {
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}
	if err := ValidateNonEmptyString(convertedBy, "convertedBy", MaxStringLen); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}
	if err := ValidateNonEmptyString(conversionRef, "conversionRef", MaxStringLen); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}
	if err := ValidateNonEmptyString(conversionDate, "conversionDate", MaxStringLen); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}

	exchangeRate, err := strconv.ParseFloat(exchangeRateStr, 64)
	if err != nil {
		return fmt.Errorf("ConvertRetention: invalid exchangeRate: %w", err)
	}
	if err := ValidateExchangeRate(exchangeRate); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}
	amountBirr, err := strconv.ParseFloat(amountBirrStr, 64)
	if err != nil {
		return fmt.Errorf("ConvertRetention: invalid amountBirr: %w", err)
	}
	if err := ValidateAmount(amountBirr, "amountBirr"); err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return fmt.Errorf("ConvertRetention: %w", err)
	}
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ConvertRetention: failed to get MSP ID: %w", err)
	}
	if mspID != "NBEMSP" {
		return fmt.Errorf("ConvertRetention: unauthorized - only NBEMSP can convert retained proceeds (attempted by: %s)", mspID)
	}
	if payment.RetentionConverted {
		return fmt.Errorf("ConvertRetention: retention already converted for payment %s", paymentID)
	}
	switch payment.Status {
	case "CONFIRMED":
	default:
		return fmt.Errorf("ConvertRetention: payment %s must be CONFIRMED by NBE before retention conversion, current status: %s", paymentID, payment.Status)
	}
	if payment.RetentionRate <= 0 || payment.RetainedAmount <= 0 {
		return fmt.Errorf("ConvertRetention: payment %s has no settled retention amount", paymentID)
	}
	expectedAmountBirr := payment.RetainedAmount * exchangeRate
	if math.Abs(amountBirr-expectedAmountBirr) > 0.01 {
		return fmt.Errorf("ConvertRetention: amountBirr %.2f does not match retained amount %.2f USD × rate %.4f (expected %.2f Birr)", amountBirr, payment.RetainedAmount, exchangeRate, expectedAmountBirr)
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("ConvertRetention: failed to read Fabric transaction timestamp: %w", err)
	}

	// Keep the bank settlement conversion intact. The main amountBirr and
	// convertedAmount fields describe the non-retained portion; retention
	// conversion has its own evidence fields so it cannot overwrite them.
	payment.RetentionExchangeRate = exchangeRate
	payment.RetentionAmountBirr = amountBirr
	payment.RetentionConverted = true
	payment.RetentionConvertedBy = convertedBy
	payment.RetentionConversionRef = conversionRef
	payment.RetentionConversionDate = conversionDate
	payment.UpdatedAt = txTime

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("ConvertRetention: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("ConvertRetention: failed to save payment: %w", err)
	}

	event := map[string]interface{}{
		"eventType":     "RetentionConverted",
		"paymentID":     paymentID,
		"amountBirr":    amountBirr,
		"exchangeRate":  exchangeRate,
		"conversionRef": conversionRef,
		"timestamp":     txTime.Format(time.RFC3339),
	}
	eventJSON, _ := json.Marshal(event)
	ctx.GetStub().SetEvent("RetentionConverted", eventJSON)

	if err := c.CreateAuditLog(ctx, "CONVERT_RETENTION", "PAYMENT", paymentID, payment.Status, payment.Status,
		[]FieldChange{
			{FieldName: "retentionConverted", OldValue: "false", NewValue: "true", DataType: "bool"},
			{FieldName: "amountBirr", OldValue: "", NewValue: amountBirrStr, DataType: "number"},
		},
		fmt.Sprintf("Retention converted for payment %s: %.2f Birr @ %.4f", paymentID, amountBirr, exchangeRate),
		ComplianceMetadata{NBECompliance: true, ComplianceNote: "NBE retention conversion"}); err != nil {
		return fmt.Errorf("ConvertRetention: failed to create audit log: %w", err)
	}
	return nil
}

// RecordRetentionRelease - Record the non-retained share of a settled
// payment to the exporter (LEG3 F4). This records the release evidence
// on the payment WITHOUT changing settlement Status, and refuses a
// second release. It is allowed only after NBE confirms the bank's
// settlement and the amount must equal the ledger's non-retained share.
// Called by PaymentService.releasePayment with (paymentID,
// releaseAmount, releasedBy, releaseRef, releaseDate). The API
// connects as NBEMSP: the release is an NBE action. Deployed in
// chaincode v2.3 seq 11 and invoked live by the API since then (the
// transitional PG-only fallback in paymentService.releasePayment was
// removed in c34201ff); there is no PG-only release path anymore.
func (c *CoffeeContract) RecordRetentionRelease(ctx contractapi.TransactionContextInterface,
	paymentID, releaseAmountStr, releasedBy, releaseRef, releaseDate string) error {
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("RecordRetentionRelease: %w", err)
	}
	if err := ValidateNonEmptyString(releasedBy, "releasedBy", MaxStringLen); err != nil {
		return fmt.Errorf("RecordRetentionRelease: %w", err)
	}
	if err := ValidateNonEmptyString(releaseRef, "releaseRef", MaxStringLen); err != nil {
		return fmt.Errorf("RecordRetentionRelease: %w", err)
	}
	if err := ValidateNonEmptyString(releaseDate, "releaseDate", MaxStringLen); err != nil {
		return fmt.Errorf("RecordRetentionRelease: %w", err)
	}

	releaseAmount, err := strconv.ParseFloat(releaseAmountStr, 64)
	if err != nil {
		return fmt.Errorf("RecordRetentionRelease: invalid releaseAmount: %w", err)
	}
	if math.IsNaN(releaseAmount) || math.IsInf(releaseAmount, 0) || releaseAmount < 0 || releaseAmount > MaxAmount {
		return fmt.Errorf("RecordRetentionRelease: releaseAmount must be a finite amount between 0 and %d", MaxAmount)
	}

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RecordRetentionRelease: failed to get MSP ID: %w", err)
	}
	if mspID != "NBEMSP" {
		return fmt.Errorf("RecordRetentionRelease: unauthorized - only NBEMSP can record exporter proceeds release (attempted by: %s)", mspID)
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return fmt.Errorf("RecordRetentionRelease: %w", err)
	}
	if payment.RetentionReleased {
		return fmt.Errorf("RecordRetentionRelease: retention already released for payment %s", paymentID)
	}
	switch payment.Status {
	case "CONFIRMED":
	default:
		return fmt.Errorf("RecordRetentionRelease: payment %s must be CONFIRMED by NBE before proceeds release, current status: %s", paymentID, payment.Status)
	}
	expectedRelease := payment.Amount - payment.RetainedAmount
	if expectedRelease < 0 {
		return fmt.Errorf("RecordRetentionRelease: payment %s has an invalid retained amount %.2f for total %.2f", paymentID, payment.RetainedAmount, payment.Amount)
	}
	if math.Abs(releaseAmount-expectedRelease) > 0.01 {
		return fmt.Errorf("RecordRetentionRelease: release amount %.2f does not match the settled non-retained amount %.2f", releaseAmount, expectedRelease)
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("RecordRetentionRelease: failed to read Fabric transaction timestamp: %w", err)
	}

	payment.RetentionReleased = true
	payment.RetentionReleaseAmount = releaseAmount
	payment.RetentionReleasedBy = releasedBy
	payment.RetentionReleasedByMSP = mspID
	payment.RetentionReleaseRef = releaseRef
	payment.RetentionReleaseDate = releaseDate
	payment.UpdatedAt = txTime

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("RecordRetentionRelease: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("RecordRetentionRelease: failed to save payment: %w", err)
	}

	event := map[string]interface{}{
		"eventType":     "RetentionReleased",
		"paymentID":     paymentID,
		"releaseAmount": releaseAmount,
		"releasedBy":    releasedBy,
		"releaseRef":    releaseRef,
		"timestamp":     txTime.Format(time.RFC3339),
	}
	eventJSON, _ := json.Marshal(event)
	ctx.GetStub().SetEvent("RetentionReleased", eventJSON)

	if err := c.CreateAuditLog(ctx, "RELEASE_RETENTION", "PAYMENT", paymentID, payment.Status, payment.Status,
		[]FieldChange{
			{FieldName: "retentionReleased", OldValue: "false", NewValue: "true", DataType: "bool"},
			{FieldName: "retentionReleaseAmount", OldValue: "", NewValue: releaseAmountStr, DataType: "number"},
			{FieldName: "retentionReleaseRef", OldValue: "", NewValue: releaseRef, DataType: "string"},
		},
		fmt.Sprintf("Retention released for payment %s: %.2f USD to exporter (ref %s)", paymentID, releaseAmount, releaseRef),
		ComplianceMetadata{NBECompliance: true, ComplianceNote: "NBE non-retained proceeds release"}); err != nil {
		return fmt.Errorf("RecordRetentionRelease: failed to create audit log: %w", err)
	}
	return nil
}

// RecordForexRepatriation - Record forex repatriation against a settled
// (or confirmed) payment. Distinct from RecordForexRetention (forex.go),
// which records the NBE retention split on the forex allocation, and from
// the ExportProceedsRepatriation entity (repatriation.go), which tracks
// the NBE compliance lifecycle. This function records the repatriation
// evidence on the payment itself and deliberately does NOT change Status:
// no value in the payment machine represents repatriation, so the payment
// stays SETTLED (or CONFIRMED after ConfirmSettlement).
// Called by POST /payments/:paymentID/forex-repatriation with
// (paymentID, repatriationAmount, repatriationCurrency, exchangeRate,
// swiftReference, nbeApprovalRef). The API connects as NBEMSP.
func (c *CoffeeContract) RecordForexRepatriation(ctx contractapi.TransactionContextInterface,
	paymentID, repatriationAmountStr, repatriationCurrency, exchangeRateStr,
	swiftReference, nbeApprovalRef string) error {
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("RecordForexRepatriation: %w", err)
	}
	if err := ValidateCurrency(repatriationCurrency); err != nil {
		return fmt.Errorf("RecordForexRepatriation: %w", err)
	}
	amount, err := strconv.ParseFloat(repatriationAmountStr, 64)
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: invalid repatriation amount: %w", err)
	}
	if err := ValidateAmount(amount, "repatriationAmount"); err != nil {
		return fmt.Errorf("RecordForexRepatriation: %w", err)
	}
	exchangeRate, err := strconv.ParseFloat(exchangeRateStr, 64)
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: invalid exchange rate: %w", err)
	}
	if err := ValidateExchangeRate(exchangeRate); err != nil {
		return fmt.Errorf("RecordForexRepatriation: %w", err)
	}

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: failed to get MSP ID: %w", err)
	}
	if mspID != "NBEMSP" {
		return fmt.Errorf("RecordForexRepatriation: unauthorized - only NBE can record forex repatriation, got: %s", mspID)
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: %w", err)
	}
	if payment.Status != "SETTLED" && payment.Status != "CONFIRMED" && payment.Status != "DOCUMENTS_RELEASED" {
		return fmt.Errorf("RecordForexRepatriation: forex repatriation can only be recorded for SETTLED, CONFIRMED, or DOCUMENTS_RELEASED payments, current status: %s", payment.Status)
	}
	if payment.RepatriationAmount > 0 {
		return fmt.Errorf("RecordForexRepatriation: repatriation is already recorded for payment %s", paymentID)
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: failed to read Fabric transaction timestamp: %w", err)
	}

	previousStatus := payment.Status
	payment.RepatriationAmount = amount
	payment.RepatriationCurrency = strings.ToUpper(repatriationCurrency)
	payment.RepatriationExchangeRate = exchangeRate
	payment.RepatriationSWIFTReference = strings.TrimSpace(swiftReference)
	payment.RepatriationNBEApprovalRef = strings.TrimSpace(nbeApprovalRef)
	payment.RepatriationDate = txTime.Format(time.RFC3339)
	payment.UpdatedAt = txTime

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("RecordForexRepatriation: failed to marshal payment: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("RecordForexRepatriation: failed to save payment: %w", err)
	}

	event := map[string]interface{}{
		"eventType":            "ForexRepatriationRecorded",
		"paymentID":            paymentID,
		"repatriationAmount":   amount,
		"repatriationCurrency": payment.RepatriationCurrency,
		"swiftReference":       payment.RepatriationSWIFTReference,
		"nbeApprovalRef":       payment.RepatriationNBEApprovalRef,
		"timestamp":            txTime.Format(time.RFC3339),
	}
	eventJSON, _ := json.Marshal(event)
	ctx.GetStub().SetEvent("ForexRepatriationRecorded", eventJSON)

	changes := []FieldChange{
		{FieldName: "repatriationAmount", OldValue: "", NewValue: fmt.Sprintf("%.2f", amount), DataType: "number"},
		{FieldName: "repatriationCurrency", OldValue: "", NewValue: payment.RepatriationCurrency, DataType: "string"},
		{FieldName: "repatriationExchangeRate", OldValue: "", NewValue: fmt.Sprintf("%.4f", exchangeRate), DataType: "number"},
		{FieldName: "repatriationSwiftReference", OldValue: "", NewValue: payment.RepatriationSWIFTReference, DataType: "string"},
		{FieldName: "repatriationNbeApprovalRef", OldValue: "", NewValue: payment.RepatriationNBEApprovalRef, DataType: "string"},
	}
	// Status is unchanged by design; the audit log records the same
	// before/after status so the repatriation is traceable without
	// inventing a new payment state.
	if err := c.CreateAuditLog(ctx, "RECORD_REPATRIATION", "PAYMENT", paymentID, previousStatus, previousStatus, changes,
		fmt.Sprintf("Forex repatriation of %.2f %s recorded (SWIFT %s)", amount, payment.RepatriationCurrency, payment.RepatriationSWIFTReference),
		ComplianceMetadata{NBECompliance: true}); err != nil {
		return fmt.Errorf("RecordForexRepatriation: failed to create audit log: %w", err)
	}
	return nil
}

// ReadPayment - Get payment details
func (c *CoffeeContract) ReadPayment(ctx contractapi.TransactionContextInterface,
	paymentID string) (*PaymentSettlement, error) {

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return nil, fmt.Errorf("failed to read payment: %v", err)
	}
	if paymentJSON == nil {
		return nil, fmt.Errorf("payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	// Ensure Documents is never nil (backward compatibility)
	if payment.Documents == nil {
		payment.Documents = []string{}
	}

	return &payment, nil
}

// QueryPaymentsByExporter - Get all payments for an exporter
func (c *CoffeeContract) QueryPaymentsByExporter(ctx contractapi.TransactionContextInterface,
	exporterID string) ([]*PaymentSettlement, error) {

	queryString := fmt.Sprintf(`{"selector":{"exporterId":"%s"}}`, exporterID)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query payments: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
		}

		// Ensure Documents is never nil (backward compatibility)
		if payment.Documents == nil {
			payment.Documents = []string{}
		}

		payments = append(payments, &payment)
	}

	return payments, nil
}

// QueryAllPayments - Get all payment settlements in the system
func (c *CoffeeContract) QueryAllPayments(ctx contractapi.TransactionContextInterface) ([]*PaymentSettlement, error) {
	// NOTE: repatriation docs also carry paymentId (they link to a payment),
	// so a bare {"paymentId": {"$exists": true}} selector matched all 20 of
	// them and returned 222 rows for 202 real payments. Repatriation docs
	// are the only docs with repatriationId (verified live: 20/20 repat docs
	// carry it, 0/202 payment docs do — the same discriminator
	// QueryRepatriationsByPayment already uses in repatriation.go), so
	// exclude them explicitly. (lcId would also separate the two sets —
	// 202/202 payments carry it, 0/20 repatriations do — but the
	// repatriationId exclusion states the intent directly and does not
	// depend on every future payment carrying lcId.)
	queryString := `{"selector":{"$and":[{"paymentId":{"$exists":true}},{"repatriationId":{"$exists":false}}]}}`

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query all payments: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate payments: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			log.Printf("Warning: failed to unmarshal payment %s: %v", queryResponse.Key, err)
			continue // Skip malformed records
		}

		// Ensure Documents is never nil (backward compatibility)
		if payment.Documents == nil {
			payment.Documents = []string{}
		}

		payments = append(payments, &payment)
	}

	return payments, nil
}

// QueryPaymentsByContract - Get all payments for a specific contract
func (c *CoffeeContract) QueryPaymentsByContract(ctx contractapi.TransactionContextInterface,
	contractID string) ([]*PaymentSettlement, error) {

	queryString := fmt.Sprintf(`{"selector":{"contractId":"%s"}}`, contractID)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query payments by contract: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
		}

		// Ensure Documents is never nil (backward compatibility)
		if payment.Documents == nil {
			payment.Documents = []string{}
		}

		payments = append(payments, &payment)
	}

	return payments, nil
}

// ==================== SWIFT-SPECIFIC FUNCTIONS ====================

// InitiateSWIFTTransfer - Foreign bank initiates SWIFT payment
func (c *CoffeeContract) InitiateSWIFTTransfer(ctx contractapi.TransactionContextInterface,
	paymentID, swiftReference, senderBIC, messageType, valueDate,
	intermediary1, intermediary2, charges, remittanceInfo string) error {
	initiatorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("InitiateSWIFTTransfer: failed to get initiator MSP ID: %w", err)
	}
	if !isBankMSP(initiatorMSP) {
		return fmt.Errorf("InitiateSWIFTTransfer: unauthorized - only bank members can initiate SWIFT transfers, got: %s", initiatorMSP)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("failed to read payment: %v", err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	if payment.Status != "VERIFIED" {
		return fmt.Errorf("SWIFT transfer cannot be initiated, current status: %s", payment.Status)
	}
	if payment.LCID != "" {
		return fmt.Errorf("InitiateSWIFTTransfer: LC-backed payment %s must use its linked MT103 in the SWIFT message workflow; do not create a second payment-only transfer", paymentID)
	}

	// Update SWIFT details
	payment.SWIFTDetails.SWIFTReference = swiftReference
	payment.SWIFTDetails.MessageType = messageType
	payment.SWIFTDetails.SenderBIC = senderBIC
	payment.SWIFTDetails.ReceiverBIC = payment.ReceivingBankBIC
	payment.SWIFTDetails.ValueDate = valueDate

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.SWIFTDetails.SentDate = txTime
	payment.SWIFTDetails.Intermediary1 = intermediary1
	payment.SWIFTDetails.Intermediary2 = intermediary2
	payment.SWIFTDetails.Charges = charges
	payment.SWIFTDetails.RemittanceInfo = remittanceInfo
	payment.SWIFTDetails.Status = "SENT"

	payment.Status = "SWIFT_INITIATED"
	payment.PayingBankBIC = senderBIC
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	return ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
}

// ConfirmSWIFTReceipt - Ethiopian bank confirms SWIFT message receipt
func (c *CoffeeContract) ConfirmSWIFTReceipt(ctx contractapi.TransactionContextInterface,
	paymentID, receivedBy string) error {
	receiverMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ConfirmSWIFTReceipt: failed to get receiver MSP ID: %w", err)
	}
	if !isBankMSP(receiverMSP) {
		return fmt.Errorf("ConfirmSWIFTReceipt: unauthorized - only bank members can confirm SWIFT receipt, got: %s", receiverMSP)
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("failed to read payment: %v", err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	if payment.Status != "SWIFT_INITIATED" {
		return fmt.Errorf("SWIFT receipt cannot be confirmed, current status: %s", payment.Status)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.Status = "SWIFT_RECEIVED"
	payment.SWIFTDetails.ReceivedDate = txTime.Format(time.RFC3339)
	payment.SWIFTDetails.Status = "RECEIVED"
	payment.VerifiedBy = receivedBy
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	return ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
}

// RejectSWIFTPayment - Reject SWIFT payment (compliance/error)
func (c *CoffeeContract) RejectSWIFTPayment(ctx contractapi.TransactionContextInterface,
	paymentID, reason string) error {

	// ✅ CAPTURE MSP IDENTITY of rejecter
	rejecterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RejectSWIFTPayment: failed to get rejecter MSP ID: %w", err)
	}
	if !isBankMSP(rejecterMSP) {
		return fmt.Errorf("RejectSWIFTPayment: unauthorized - only bank members can reject SWIFT payment, got: %s", rejecterMSP)
	}

	rejecterID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		rejecterID = rejecterMSP // Fallback to MSP if cert not available
	}

	fmt.Printf("RejectSWIFTPayment: Payment being rejected by %s (MSP: %s)\n", rejecterID, rejecterMSP)

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("failed to read payment: %v", err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("payment %s does not exist", paymentID)
	}

	var payment PaymentSettlement
	err = json.Unmarshal(paymentJSON, &payment)
	if err != nil {
		return fmt.Errorf("failed to unmarshal payment: %v", err)
	}

	// GUARD (status-transition audit §17): rejecting the SWIFT leg of a
	// payment that is already SETTLED, CONFIRMED, or DOCUMENTS_RELEASED
	// rewrites history, and a SWIFT leg that is already SETTLED/REJECTED
	// is terminal. This function only touches SWIFTDetails.Status, never
	// the payment-level Status.
	if payment.Status == "SETTLED" || payment.Status == "CONFIRMED" || payment.Status == "DOCUMENTS_RELEASED" {
		return fmt.Errorf("cannot reject SWIFT payment for a %s payment", payment.Status)
	}
	if payment.SWIFTDetails.Status == "SETTLED" || payment.SWIFTDetails.Status == "REJECTED" {
		return fmt.Errorf("cannot reject SWIFT payment, SWIFT status is already %s", payment.SWIFTDetails.Status)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.SWIFTDetails.Status = "REJECTED"
	payment.SWIFTDetails.RejectionReason = reason
	payment.Comments = "SWIFT payment rejected: " + reason
	payment.RejectedBy = rejecterID     // ✅ Record WHO rejected (X.509 cert)
	payment.RejectedByMSP = rejecterMSP // ✅ Record rejecter's MSP
	payment.UpdatedAt = txTime

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	return ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
}

// QueryPaymentsBySWIFTReference - Find payment by SWIFT reference
func (c *CoffeeContract) QueryPaymentsBySWIFTReference(ctx contractapi.TransactionContextInterface,
	swiftReference string) ([]*PaymentSettlement, error) {

	queryString := fmt.Sprintf(`{"selector":{"swiftDetails.swiftReference":"%s"}}`, swiftReference)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query payments: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
		}
		payments = append(payments, &payment)
	}

	return payments, nil
}

// QueryPaymentsByStatus - Get payments by status
func (c *CoffeeContract) QueryPaymentsByStatus(ctx contractapi.TransactionContextInterface,
	status string) ([]*PaymentSettlement, error) {

	queryString := fmt.Sprintf(`{"selector":{"status":"%s"}}`, status)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query payments: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
		}

		// Ensure Documents is never nil (backward compatibility)
		if payment.Documents == nil {
			payment.Documents = []string{}
		}

		payments = append(payments, &payment)
	}

	return payments, nil
}

// ==================== PAYMENT METHOD-SPECIFIC FUNCTIONS ====================
// Added June 26, 2026 for payment method differentiation

// ReleaseDocumentsToBuyer - Release documents to buyer (CAD/LC only, after payment confirmed)
func (c *CoffeeContract) ReleaseDocumentsToBuyer(ctx contractapi.TransactionContextInterface,
	paymentID string) error {
	if err := requireBankMSP(ctx, "ReleaseDocumentsToBuyer"); err != nil {
		return err
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return err
	}

	// Validate payment method requires document control
	if payment.PaymentMethod != "CAD" && payment.PaymentMethod != "LC" {
		return fmt.Errorf("document release only applicable for CAD/LC (current method: %s)", payment.PaymentMethod)
	}

	// Verify payment received (for CAD) or settled (for LC)
	// CONFIRMED is accepted too: a confirmed settlement is still a
	// confirmed payment, and confirmation must not block document release.
	validStatuses := map[string]bool{
		"PAYMENT_RECEIVED": true, // CAD
		"SETTLED":          true, // LC
		"CONFIRMED":        true, // LC, after ConfirmSettlement
	}
	if !validStatuses[payment.Status] {
		return fmt.Errorf("documents can only be released after payment confirmed (current status: %s)", payment.Status)
	}
	if payment.PaymentMethod == "LC" {
		if payment.LCID == "" {
			return fmt.Errorf("documents cannot be released: LC payment %s has no linked LC", paymentID)
		}
		lcJSON, err := ctx.GetStub().GetState("LC_" + payment.LCID)
		if err != nil {
			return fmt.Errorf("documents cannot be released: failed to read linked LC %s: %w", payment.LCID, err)
		}
		if lcJSON == nil {
			return fmt.Errorf("documents cannot be released: linked LC %s does not exist", payment.LCID)
		}
		var lc LetterOfCredit
		if err := json.Unmarshal(lcJSON, &lc); err != nil {
			return fmt.Errorf("documents cannot be released: failed to read linked LC %s: %w", payment.LCID, err)
		}
		if lc.Status != "SETTLED" || lc.ContractID != payment.ContractID || lc.ExporterID != payment.ExporterID {
			return fmt.Errorf("documents cannot be released: linked LC %s must be SETTLED and match payment %s", payment.LCID, paymentID)
		}
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Release documents
	payment.DocumentsHeldBy = "RELEASED"
	payment.DocumentReleaseDate = txTime.Format(time.RFC3339)

	// Update payment
	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	fmt.Printf("Documents released to buyer for payment %s (%s method)\n", paymentID, payment.PaymentMethod)
	return nil
}

// ReceiveAdvancePayment - Track advance payment (for TT_ADVANCE/ADVANCE methods)
func (c *CoffeeContract) ReceiveAdvancePayment(ctx contractapi.TransactionContextInterface,
	paymentID string, advancePercentageStr string, amountReceivedStr string) error {
	if err := requireBankMSP(ctx, "ReceiveAdvancePayment"); err != nil {
		return err
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return err
	}

	// Validate payment method
	if payment.PaymentMethod != "ADVANCE" && payment.PaymentMethod != "TT_ADVANCE" {
		return fmt.Errorf("advance payment only for ADVANCE/TT_ADVANCE methods (current: %s)", payment.PaymentMethod)
	}

	// GUARD (status-transition audit §17): the advance can only be
	// received from the states the validator tables say precede
	// ADVANCE_RECEIVED (PENDING, ADVANCE_REQUESTED for TT_ADVANCE,
	// PROFORMA_ISSUED for ADVANCE). No function ever assigns
	// ADVANCE_REQUESTED/PROFORMA_ISSUED today, so in practice this means
	// PENDING; the other two are accepted so the guard does not make the
	// function dead if those states are ever produced.
	if payment.Status != "PENDING" && payment.Status != "ADVANCE_REQUESTED" && payment.Status != "PROFORMA_ISSUED" {
		return fmt.Errorf("advance payment cannot be received from status %s (must be PENDING, ADVANCE_REQUESTED, or PROFORMA_ISSUED)", payment.Status)
	}

	advancePercentage, err := strconv.ParseFloat(advancePercentageStr, 64)
	if err != nil {
		return fmt.Errorf("invalid advance percentage: %v", err)
	}

	amountReceived, err := strconv.ParseFloat(amountReceivedStr, 64)
	if err != nil {
		return fmt.Errorf("invalid amount received: %v", err)
	}

	if advancePercentage <= 0 || advancePercentage > 100 {
		return fmt.Errorf("advance percentage must be between 0 and 100")
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.PaymentStage = "ADVANCE"
	payment.AdvancePercentage = advancePercentage
	payment.AdvanceAmount = amountReceived
	payment.BalanceAmount = payment.Amount - amountReceived
	payment.Status = "ADVANCE_RECEIVED"
	payment.UpdatedAt = txTime

	// Calculate retention on advance
	payment.RetentionRate = 100.0 // Default NBE retention
	payment.RetainedAmount = amountReceived * (payment.RetentionRate / 100)
	payment.ConvertedAmount = amountReceived - payment.RetainedAmount

	// Apply exchange rate if available
	if payment.ExchangeRate > 0 {
		payment.AmountBirr = payment.ConvertedAmount * payment.ExchangeRate
	}

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	fmt.Printf("Advance payment received: %.0f%% (%.2f %s) for payment %s\n",
		advancePercentage, amountReceived, payment.Currency, paymentID)
	return nil
}

// ReceiveBalancePayment - Track balance payment after advance
func (c *CoffeeContract) ReceiveBalancePayment(ctx contractapi.TransactionContextInterface,
	paymentID string, amountReceivedStr string) error {
	if err := requireBankMSP(ctx, "ReceiveBalancePayment"); err != nil {
		return err
	}

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return err
	}

	if payment.PaymentStage != "ADVANCE" {
		return fmt.Errorf("balance can only be received after advance (current stage: %s)", payment.PaymentStage)
	}

	// GUARD (status-transition audit §17): the stage check alone does not
	// prove the advance was recorded — require the matching Status too.
	if payment.Status != "ADVANCE_RECEIVED" {
		return fmt.Errorf("balance can only be received after an advance payment (current status: %s)", payment.Status)
	}

	amountReceived, err := strconv.ParseFloat(amountReceivedStr, 64)
	if err != nil {
		return fmt.Errorf("invalid amount received: %v", err)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	payment.PaymentStage = "BALANCE"
	payment.Status = "BALANCE_RECEIVED"
	payment.UpdatedAt = txTime

	// Calculate retention on balance
	balanceRetained := amountReceived * (payment.RetentionRate / 100)
	balanceConverted := amountReceived - balanceRetained

	// Update totals
	payment.RetainedAmount += balanceRetained
	payment.ConvertedAmount += balanceConverted

	if payment.ExchangeRate > 0 {
		balanceBirr := balanceConverted * payment.ExchangeRate
		payment.AmountBirr += balanceBirr
	}

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	fmt.Printf("Balance payment received: %.2f %s for payment %s (total now complete)\n",
		amountReceived, payment.Currency, paymentID)
	return nil
}

// UpdatePaymentStatus - Generic status update with validation
func (c *CoffeeContract) UpdatePaymentStatus(ctx contractapi.TransactionContextInterface,
	paymentID string, newStatus string) error {

	payment, err := c.ReadPayment(ctx, paymentID)
	if err != nil {
		return err
	}

	// Validate status transition
	if err := validateStatusTransition(payment.Status, newStatus, payment.PaymentMethod); err != nil {
		return err
	}
	// Status validation alone is not evidence that money moved. Keep
	// financially meaningful edges on their dedicated transactions so a
	// generic status write cannot bypass documents, SWIFT, a receipt, or
	// NBE confirmation.
	switch newStatus {
	case "SWIFT_INITIATED", "SWIFT_RECEIVED", "SWIFT_FAILED",
		"ADVANCE_RECEIVED", "BALANCE_RECEIVED", "PAYMENT_RECEIVED",
		"SETTLED", "CONFIRMED", "DOCUMENTS_RELEASED", "COMPLETED":
		return fmt.Errorf("UpdatePaymentStatus: %s requires its dedicated payment, SWIFT, document-release, or settlement action", newStatus)
	}

	// ✅ BLOCKCHAIN FEATURE: Capture MSP identity for non-repudiation
	updaterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get MSP ID: %w", err)
	}
	if updaterMSP != "BanksMSP" {
		return fmt.Errorf("UpdatePaymentStatus: unauthorized - only BanksMSP can update payment status, got: %s", updaterMSP)
	}
	if payment.PaymentMethod == "LC" {
		return fmt.Errorf("UpdatePaymentStatus: LC payments must use their dedicated document, SWIFT, and settlement actions")
	}

	updaterID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		updaterID = updaterMSP // Fallback to MSP name if X.509 cert unavailable
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	oldStatus := payment.Status
	payment.Status = newStatus
	payment.UpdatedAt = txTime
	payment.LastUpdatedBy = updaterID     // ✅ Record WHO updated (X.509 certificate)
	payment.LastUpdatedByMSP = updaterMSP // ✅ Record organization

	paymentJSON, err := json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("failed to marshal payment: %v", err)
	}

	err = ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON)
	if err != nil {
		return err
	}

	fmt.Printf("Payment %s status updated: %s → %s (%s method)\n",
		paymentID, oldStatus, newStatus, payment.PaymentMethod)
	return nil
}

// QueryPaymentsByMethod - Get all payments by payment method
func (c *CoffeeContract) QueryPaymentsByMethod(ctx contractapi.TransactionContextInterface,
	paymentMethod string) ([]*PaymentSettlement, error) {

	queryString := fmt.Sprintf(`{"selector":{"paymentMethod":"%s"}}`, paymentMethod)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query payments: %v", err)
	}
	defer resultsIterator.Close()

	var payments []*PaymentSettlement
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var payment PaymentSettlement
		err = json.Unmarshal(queryResponse.Value, &payment)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal payment: %v", err)
		}

		// Ensure Documents is never nil (backward compatibility)
		if payment.Documents == nil {
			payment.Documents = []string{}
		}

		payments = append(payments, &payment)
	}

	return payments, nil
}

// ==================== CONSIGNMENT STRUCTURE ====================
// Added July 2, 2026 - CBE Section 3.2.iv implementation
// LIMITED TO: Fruits, Flowers, Meat only

type Consignment struct {
	ConsignmentID     string    `json:"consignmentId"`     // Unique consignment ID
	ExporterID        string    `json:"exporterId"`        // Exporter/Consignor
	CommodityType     string    `json:"commodityType"`     // FRUITS, FLOWERS, MEAT (only these allowed)
	Description       string    `json:"description"`       // Commodity description
	BuyerName         string    `json:"buyerName"`         // Consignee/Agent name
	BuyerAddress      string    `json:"buyerAddress"`      // Consignee address
	BuyerCountry      string    `json:"buyerCountry"`      // Destination country
	PermitAmount      float64   `json:"permitAmount"`      // Authorized permit value (USD)
	Currency          string    `json:"currency"`          // Default: USD
	SettledAmount     float64   `json:"settledAmount"`     // Amount actually received after sale
	OutstandingAmount float64   `json:"outstandingAmount"` // Difference (permitAmount - settledAmount)
	Status            string    `json:"status"`            // PERMITTED, SHIPPED, SOLD, SETTLED, OUTSTANDING
	PermitNumber      string    `json:"permitNumber"`      // NBE permit reference
	PermitDate        time.Time `json:"permitDate"`        // When permit issued
	ShipmentDate      string    `json:"shipmentDate"`      // When goods shipped
	SalesDate         string    `json:"salesDate"`         // When goods sold abroad
	SettlementDate    string    `json:"settlementDate"`    // When payment received
	SettlementDueDate string    `json:"settlementDueDate"` // Deadline for settlement (typically 90 days)
	SalesReports      []string  `json:"salesReports"`      // Sales reports from agent
	ReceivingBank     string    `json:"receivingBank"`     // Ethiopian bank
	ReceivingBankBIC  string    `json:"receivingBankBic"`  // SWIFT BIC
	PaymentReferences []string  `json:"paymentReferences"` // Multiple SWIFT references (partial payments)
	Warnings          []string  `json:"warnings"`          // Outstanding balance warnings
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

// ==================== DOCUMENTARY COLLECTION (CAD) FUNCTIONS ====================

// RegisterDocumentaryCollection - Register CAD transaction (URC 522 compliant)
func (c *CoffeeContract) RegisterDocumentaryCollection(ctx contractapi.TransactionContextInterface,
	collectionID, contractID, exporterID, drawerName, draweeName, draweeAddress,
	amountStr, currency, paymentTerm, acceptanceDaysStr, remittingBank, remittingBankBIC,
	collectingBank, collectingBankBIC, instructions string, documents []string) error {
	if err := requireBankMSP(ctx, "RegisterDocumentaryCollection"); err != nil {
		return err
	}

	// Validate payment term
	if paymentTerm != "SIGHT" && paymentTerm != "ACCEPTANCE" {
		return fmt.Errorf("payment term must be SIGHT or ACCEPTANCE")
	}

	amount, err := strconv.ParseFloat(amountStr, 64)
	if err != nil {
		return fmt.Errorf("invalid amount: %v", err)
	}

	acceptanceDays, _ := strconv.Atoi(acceptanceDaysStr)
	if paymentTerm == "ACCEPTANCE" && acceptanceDays <= 0 {
		return fmt.Errorf("acceptance days required for ACCEPTANCE term")
	}

	// Check if collection already exists
	existingCAD, err := ctx.GetStub().GetState("CAD_" + collectionID)
	if err != nil {
		return fmt.Errorf("failed to read collection: %v", err)
	}
	if existingCAD != nil {
		return fmt.Errorf("documentary collection %s already exists", collectionID)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	collection := DocumentaryCollection{
		CollectionID:      collectionID,
		ContractID:        contractID,
		ExporterID:        exporterID,
		DrawerName:        drawerName,
		DraweeName:        draweeName,
		DraweeAddress:     draweeAddress,
		Amount:            amount,
		Currency:          currency,
		PaymentTerm:       paymentTerm,
		AcceptanceDays:    acceptanceDays,
		RemittingBank:     remittingBank,
		RemittingBankBIC:  remittingBankBIC,
		CollectingBank:    collectingBank,
		CollectingBankBIC: collectingBankBIC,
		Documents:         documents,
		Instructions:      instructions,
		Status:            "SENT",
		SentDate:          txTime,
		CreatedAt:         txTime,
		UpdatedAt:         txTime,
	}

	collectionJSON, err := json.Marshal(collection)
	if err != nil {
		return fmt.Errorf("failed to marshal collection: %v", err)
	}

	err = ctx.GetStub().PutState("CAD_"+collectionID, collectionJSON)
	if err != nil {
		return err
	}

	// Create audit log
	changes := []FieldChange{
		{FieldName: "collectionId", OldValue: "", NewValue: collectionID, DataType: "string"},
		{FieldName: "amount", OldValue: "", NewValue: amountStr, DataType: "number"},
		{FieldName: "paymentTerm", OldValue: "", NewValue: paymentTerm, DataType: "string"},
		{FieldName: "status", OldValue: "", NewValue: "SENT", DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    false,
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: fmt.Sprintf("Documentary collection registered per URC 522, %s payment", paymentTerm),
	}

	err = c.CreateAuditLog(ctx, "CREATE", "CAD", collectionID, "", "SENT", changes,
		fmt.Sprintf("Documentary collection sent to %s", collectingBank), compliance)
	if err != nil {
		return fmt.Errorf("RegisterDocumentaryCollection: failed to create audit log: %w", err)
	}

	fmt.Printf("✅ Documentary Collection registered: %s (%s, %s %.2f)\n",
		collectionID, paymentTerm, currency, amount)
	return nil
}

// UpdateCADStatus - Update documentary collection status
func (c *CoffeeContract) UpdateCADStatus(ctx contractapi.TransactionContextInterface,
	collectionID, newStatus, notes string) error {
	if err := requireBankMSP(ctx, "UpdateCADStatus"); err != nil {
		return err
	}

	validStatuses := map[string]bool{
		"SENT": true, "FORWARDED": true, "PRESENTED": true,
		"ACCEPTED": true, "REJECTED": true,
	}
	if !validStatuses[newStatus] {
		return fmt.Errorf("invalid CAD status: %s", newStatus)
	}

	collectionJSON, err := ctx.GetStub().GetState("CAD_" + collectionID)
	if err != nil {
		return fmt.Errorf("failed to read collection: %v", err)
	}
	if collectionJSON == nil {
		return fmt.Errorf("collection %s does not exist", collectionID)
	}

	var collection DocumentaryCollection
	err = json.Unmarshal(collectionJSON, &collection)
	if err != nil {
		return fmt.Errorf("failed to unmarshal collection: %v", err)
	}

	// GUARD (status-transition audit §17): UpdateCADStatus used to accept
	// any caller-supplied target from any state. The step functions in
	// collection.go define the machine — SENT -> PRESENTED -> ACCEPTED ->
	// PAID is reached only through RecordCADPayment, with FORWARDED as an
	// intermediate hop after SENT and REJECTED reachable from any pre-payment state. PAID is terminal here
	// (RETURNED goes through ReturnDocumentaryCollection).
	allowedCADTransitions := map[string]map[string]bool{
		"SENT":      {"FORWARDED": true, "PRESENTED": true, "REJECTED": true},
		"FORWARDED": {"PRESENTED": true, "REJECTED": true},
		"PRESENTED": {"ACCEPTED": true, "REJECTED": true},
		"ACCEPTED":  {"REJECTED": true},
	}
	if !allowedCADTransitions[collection.Status][newStatus] {
		return fmt.Errorf("UpdateCADStatus: invalid transition from %s to %s", collection.Status, newStatus)
	}

	oldStatus := collection.Status
	collection.Status = newStatus

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()
	collection.UpdatedAt = txTime

	// Update relevant date fields
	switch newStatus {
	case "PRESENTED":
		collection.PresentationDate = txTime.Format(time.RFC3339)
	case "ACCEPTED":
		collection.AcceptanceDate = txTime.Format(time.RFC3339)
	case "REJECTED":
		collection.ReturnReason = notes
	}

	collectionJSON, err = json.Marshal(collection)
	if err != nil {
		return fmt.Errorf("failed to marshal collection: %v", err)
	}

	err = ctx.GetStub().PutState("CAD_"+collectionID, collectionJSON)
	if err != nil {
		return err
	}

	fmt.Printf("CAD %s status updated: %s → %s\n", collectionID, oldStatus, newStatus)
	return nil
}

// RecordCADPayment - Record payment received for documentary collection
func (c *CoffeeContract) RecordCADPayment(ctx contractapi.TransactionContextInterface,
	collectionID, paymentReference, amountReceivedStr string) error {

	// GUARD (status-transition audit §17 #17): only the collecting bank
	// records a CAD payment, and only from a presented or accepted
	// collection — the same PAID edge UpdateCADStatus enforces
	// (PRESENTED → PAID, ACCEPTED → PAID). The old function set PAID
	// from any state for any caller, so a SENT collection (never
	// presented) or an already-PAID / REJECTED one could be marked
	// paid, and a second payment could overwrite the first.
	collectorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("failed to get MSP ID: %v", err)
	}
	if !isBankMSP(collectorMSP) {
		return fmt.Errorf("unauthorized: only Banks can record a CAD payment (caller: %s)", collectorMSP)
	}

	collectionJSON, err := ctx.GetStub().GetState("CAD_" + collectionID)
	if err != nil {
		return fmt.Errorf("failed to read collection: %v", err)
	}
	if collectionJSON == nil {
		return fmt.Errorf("collection %s does not exist", collectionID)
	}

	var collection DocumentaryCollection
	err = json.Unmarshal(collectionJSON, &collection)
	if err != nil {
		return fmt.Errorf("failed to unmarshal collection: %v", err)
	}

	if collection.Status != "PRESENTED" && collection.Status != "ACCEPTED" {
		return fmt.Errorf("RecordCADPayment: invalid transition from %s to PAID (payment can only be recorded for a PRESENTED or ACCEPTED collection)", collection.Status)
	}

	amountReceived, err := strconv.ParseFloat(amountReceivedStr, 64)
	if err != nil {
		return fmt.Errorf("invalid amount: %v", err)
	}
	if err := ValidateNonEmptyString(strings.TrimSpace(paymentReference), "paymentReference", MaxIDLen); err != nil {
		return fmt.Errorf("RecordCADPayment: %w", err)
	}
	if math.IsNaN(amountReceived) || math.IsInf(amountReceived, 0) || amountReceived <= 0 {
		return fmt.Errorf("RecordCADPayment: amount received must be a finite amount greater than zero")
	}
	if math.Abs(amountReceived-collection.Amount) > 0.01 {
		return fmt.Errorf("RecordCADPayment: CAD collections require full payment; received %.2f but amount due is %.2f %s", amountReceived, collection.Amount, collection.Currency)
	}
	actorID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		actorID = collectorMSP
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	oldCollectionStatus := collection.Status
	collection.Status = "PAID"
	collection.PaymentDate = txTime.Format(time.RFC3339)
	collection.PaymentReference = strings.TrimSpace(paymentReference)
	collection.AmountReceived = amountReceived
	collection.SettledBy = actorID
	collection.SettledByMSP = collectorMSP
	collection.Remarks = "Payment received: " + strings.TrimSpace(paymentReference)
	collection.UpdatedAt = txTime
	if collection.PermitID != "" {
		if err := c.SettleExportPermit(ctx, collection.PermitID, fmt.Sprintf("%.2f", amountReceived)); err != nil {
			return fmt.Errorf("RecordCADPayment: could not settle linked export permit %s: %w", collection.PermitID, err)
		}
	}
	if err := c.CreateAuditLog(ctx, "RECORD_PAYMENT", "CAD", collectionID, oldCollectionStatus, "PAID", []FieldChange{
		{FieldName: "amountReceived", OldValue: "", NewValue: fmt.Sprintf("%.2f", amountReceived), DataType: "number"},
		{FieldName: "paymentReference", OldValue: "", NewValue: collection.PaymentReference, DataType: "string"},
		{FieldName: "settledBy", OldValue: "", NewValue: actorID, DataType: "string"},
	}, "CAD payment recorded against the full presented collection amount", ComplianceMetadata{UCP600Check: false}); err != nil {
		return fmt.Errorf("RecordCADPayment: failed to create audit log: %w", err)
	}

	collectionJSON, err = json.Marshal(collection)
	if err != nil {
		return fmt.Errorf("failed to marshal collection: %v", err)
	}

	err = ctx.GetStub().PutState("CAD_"+collectionID, collectionJSON)
	if err != nil {
		return err
	}

	fmt.Printf("✅ CAD payment recorded: %s (%.2f %s, Ref: %s)\n",
		collectionID, amountReceived, collection.Currency, paymentReference)
	return nil
}

// QueryDocumentaryCollectionsByExporter - Get all CAD collections for exporter
func (c *CoffeeContract) QueryDocumentaryCollectionsByExporter(ctx contractapi.TransactionContextInterface,
	exporterID string) ([]*DocumentaryCollection, error) {

	queryString := fmt.Sprintf(`{"selector":{"exporterId":"%s"}}`, exporterID)

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query collections: %v", err)
	}
	defer resultsIterator.Close()

	var collections []*DocumentaryCollection
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var collection DocumentaryCollection
		err = json.Unmarshal(queryResponse.Value, &collection)
		if err != nil {
			return nil, fmt.Errorf("failed to unmarshal collection: %v", err)
		}
		collections = append(collections, &collection)
	}

	return collections, nil
}
