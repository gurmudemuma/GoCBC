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

// ==================== LETTER OF CREDIT STRUCTURE ====================

type LetterOfCredit struct {
	LCID            string    `json:"lcId"`
	ContractID      string    `json:"contractId"`
	ExporterID      string    `json:"exporterId"`
	IssuingBank     string    `json:"issuingBank"`  // Buyer's bank (opens LC)
	AdvisingBank    string    `json:"advisingBank"` // Exporter's bank (receives LC)
	Beneficiary     string    `json:"beneficiary"`  // Exporter company name
	Amount          float64   `json:"amount"`
	Currency        string    `json:"currency"`
	Status          string    `json:"status"` // REQUESTED, APPROVED, ISSUED, UTILIZED, REJECTED, EXPIRED
	ExpiryDate      string    `json:"expiryDate"`
	RequestDate     time.Time `json:"requestDate"`
	ApprovalDate    string    `json:"approvalDate"`
	IssueDate       string    `json:"issueDate"`
	UtilizationDate string    `json:"utilizationDate"`
	Documents       []string  `json:"documents"` // Required documents
	Terms           string    `json:"terms"`
	// SEQ 11 (E2E leg 1, F14): the 17-field LC form's shipping /
	// payment fields. They were PG-only — the ledger LC read null for
	// all four. Optional + omitempty so legacy pre-v2.3 LCs still read
	// (same pattern as the rejection fields below).
	LatestShipmentDate string `json:"latestShipmentDate,omitempty" metadata:",optional"`
	PortOfLoading      string `json:"portOfLoading,omitempty" metadata:",optional"`
	PortOfDischarge    string `json:"portOfDischarge,omitempty" metadata:",optional"`
	PaymentTerms       string `json:"paymentTerms,omitempty" metadata:",optional"`
	ShipmentID         string `json:"shipmentId,omitempty" metadata:",optional"`
	// LC Amendments (real-world LCs frequently amended)
	Amendments     []LCAmendment `json:"amendments"`     // Amendment history
	AmendmentCount int           `json:"amendmentCount"` // Total amendments
	// Document Discrepancies (common in LC negotiations)
	Discrepancies       []LCDiscrepancy `json:"discrepancies"`       // Document issues
	DiscrepancyResolved bool            `json:"discrepancyResolved"` // All resolved?
	// Negotiation Status
	NegotiationStatus string `json:"negotiationStatus"` // NOT_STARTED, UNDER_NEGOTIATION, ACCEPTED, REJECTED
	NegotiationDate   string `json:"negotiationDate"`   // Date negotiation started
	NegotiatingBank   string `json:"negotiatingBank"`   // Bank negotiating documents
	// ✅ MSP Identity Fields
	ApprovedBy       string `json:"approvedBy"`       // X.509 certificate of approver
	ApprovedByMSP    string `json:"approvedByMsp"`    // MSP ID of approver
	IssuedBy         string `json:"issuedBy"`         // X.509 certificate of issuer
	IssuedByMSP      string `json:"issuedByMsp"`      // MSP ID of issuer
	LastUpdatedBy    string `json:"lastUpdatedBy"`    // X.509 certificate of last updater
	LastUpdatedByMSP string `json:"lastUpdatedByMsp"` // MSP ID of last updater
	// Rejection fields are only populated when an LC (or its documents) is
	// rejected. They MUST be marked metadata:",optional": the
	// fabric-contract-api-go response schema treats every struct field as
	// required unless tagged optional, while encoding/json omits empty
	// `,omitempty` fields — so a never-rejected LC (including every legacy
	// pre-v2.3 LC) failed ReadLC/QueryAllLCs with "… is required".
	// Optional in the schema + omitted when empty keeps the wire shape
	// unchanged and lets both fresh and legacy docs read back.
	RejectionReason         string    `json:"rejectionReason,omitempty" metadata:",optional"`
	RejectedBy              string    `json:"rejectedBy,omitempty" metadata:",optional"`
	RejectedByMSP           string    `json:"rejectedByMsp,omitempty" metadata:",optional"`
	RejectionDate           string    `json:"rejectionDate,omitempty" metadata:",optional"`
	DocumentRejectionReason string    `json:"documentRejectionReason,omitempty" metadata:",optional"`
	DocumentRejectedBy      string    `json:"documentRejectedBy,omitempty" metadata:",optional"`
	DocumentRejectedByMSP   string    `json:"documentRejectedByMsp,omitempty" metadata:",optional"`
	DocumentRejectionDate   string    `json:"documentRejectionDate,omitempty" metadata:",optional"`
	CreatedAt               time.Time `json:"createdAt"`
	UpdatedAt               time.Time `json:"updatedAt"`
}

// LC Amendment structure
type LCAmendment struct {
	AmendmentNo   int       `json:"amendmentNo"`
	AmendmentDate time.Time `json:"amendmentDate"`
	Changes       string    `json:"changes"`     // Description of changes
	Status        string    `json:"status"`      // PENDING, APPROVED, REJECTED
	RequestedBy   string    `json:"requestedBy"` // Fabric identity of the maker
	ApprovedBy    string    `json:"approvedBy"`  // Fabric identity of the checker
	ApprovedByMSP string    `json:"approvedByMsp,omitempty" metadata:",optional"`
}

// LC Discrepancy structure
type LCDiscrepancy struct {
	DiscrepancyID     string    `json:"discrepancyId"`
	DiscrepancyType   string    `json:"discrepancyType,omitempty" metadata:",optional"`
	Severity          string    `json:"severity,omitempty" metadata:",optional"`
	Document          string    `json:"document"` // Which document has issue
	Issue             string    `json:"issue"`    // Description of problem
	AffectedClauses   string    `json:"affectedClauses,omitempty" metadata:",optional"`
	RecommendedAction string    `json:"recommendedAction,omitempty" metadata:",optional"`
	ReportedDate      time.Time `json:"reportedDate"`
	ReportedBy        string    `json:"reportedBy,omitempty" metadata:",optional"`
	ReportedByMSP     string    `json:"reportedByMsp,omitempty" metadata:",optional"`
	ResolvedDate      string    `json:"resolvedDate"` // ISO date when resolved
	Resolution        string    `json:"resolution"`   // How it was resolved
	ResolvedBy        string    `json:"resolvedBy,omitempty" metadata:",optional"`
	ResolvedByMSP     string    `json:"resolvedByMsp,omitempty" metadata:",optional"`
	Status            string    `json:"status"` // OPEN, RESOLVED, WAIVED, REJECTED
}

func isBankMSP(mspID string) bool {
	switch mspID {
	case "BanksMSP", "BankMSP", "CommercialBankOfEthiopiaMSP", "AwashBankMSP", "DashenBankMSP":
		return true
	default:
		return false
	}
}

func requireBankMSP(ctx contractapi.TransactionContextInterface, operation string) error {
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("%s: failed to get caller MSP ID: %w", operation, err)
	}
	if !isBankMSP(mspID) {
		return fmt.Errorf("%s: unauthorized - only bank members may perform this action, got: %s", operation, mspID)
	}
	return nil
}

// ==================== LC FUNCTIONS ====================

// RequestLC - Exporter requests Letter of Credit from bank
// AUTO-MAPS: Contract details, issuing bank (buyer's bank), advising bank (exporter's bank)
// Trailing args are explicit overrides: when the caller supplies an
// issuing/advising bank (the 17-field LC form does), the ledger records
// exactly that bank; when empty, the contract's banks are used, as before.
// (F6a probe: the explicit banks never reached the chaincode, so PG/API
// said 'Deutsche Bank AG' while the ledger recorded the contract's
// buyerBank 'Chase Bank New York'.)
func (c *CoffeeContract) RequestLC(ctx contractapi.TransactionContextInterface,
	lcID, contractID, exporterID, bankName, amountStr, currency, expiryDate string,
	// LEG 1 (F6a): trailing beneficiary + terms. The API always passes
	// all 9 args; the 17-field LC form's beneficiary/terms were silently
	// dropped before (ledger stored '' for both).
	beneficiary, terms string,
	// SEQ 9 (F6a fix): explicit issuing/advising banks. Appended after
	// beneficiary/terms so existing 7- and 9-arg callers keep working
	// once updated; empty means "derive from the contract".
	// SEQ 11 (E2E leg 1, F14): the 17-field LC form's shipping/payment
	// fields, appended after the banks. Empty means "not supplied" — the
	// API now requires them on the manual request path, and the
	// contract-approval handoff derives them from the contract.
	issuingBankArg, advisingBankArg string,
	latestShipmentDate, portOfLoading, portOfDischarge, paymentTerms string) error {

	fmt.Printf("=== RequestLC called: lcID=%s, contractID=%s ===\n", lcID, contractID)
	requesterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RequestLC: failed to get requester MSP ID: %w", err)
	}
	if requesterMSP != "ECTAMSP" {
		return fmt.Errorf("RequestLC: unauthorized - exporter LC requests must be submitted through ECTA, got: %s", requesterMSP)
	}

	// VALIDATION: IDs
	if err := ValidateID(lcID, "lcID"); err != nil {
		return fmt.Errorf("RequestLC: %w", err)
	}
	if err := ValidateID(contractID, "contractID"); err != nil {
		return fmt.Errorf("RequestLC: %w", err)
	}

	// Parse amount
	amount, err := strconv.ParseFloat(amountStr, 64)
	if err != nil {
		fmt.Printf("RequestLC ERROR: invalid amount: %v\n", err)
		return fmt.Errorf("RequestLC: invalid amount: %w", err)
	}

	// VALIDATION: Amount
	if err := ValidateAmount(amount, "amount"); err != nil {
		fmt.Printf("RequestLC ERROR: %v\n", err)
		return fmt.Errorf("RequestLC: %w", err)
	}

	// VALIDATION: Currency
	if err := ValidateCurrency(currency); err != nil {
		return fmt.Errorf("RequestLC: %w", err)
	}

	// VALIDATION: Expiry date
	if expiryDate != "" {
		if err := ValidateDate(expiryDate); err != nil {
			return fmt.Errorf("RequestLC: %w", err)
		}
	}

	// SEQ 11 (E2E leg 1, F14): latest shipment date, when supplied,
	// must be a valid date like the expiry date.
	if latestShipmentDate != "" {
		if err := ValidateDate(latestShipmentDate); err != nil {
			return fmt.Errorf("RequestLC: invalid latestShipmentDate: %w", err)
		}
	}

	// Fetch contract data for auto-mapping
	fmt.Printf("RequestLC: Fetching contract %s for data mapping...\n", contractID)
	contractJSON, err := ctx.GetStub().GetState("CONTRACT_" + contractID)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to read contract: %v\n", err)
		return fmt.Errorf("RequestLC: failed to read contract %s: %w", contractID, err)
	}
	if contractJSON == nil {
		fmt.Printf("RequestLC ERROR: contract %s does not exist\n", contractID)
		return fmt.Errorf("RequestLC: contract %s does not exist", contractID)
	}

	var contract SalesContract
	err = json.Unmarshal(contractJSON, &contract)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to unmarshal contract: %v\n", err)
		return fmt.Errorf("failed to unmarshal contract: %v", err)
	}

	// ✅ CRITICAL VALIDATION: Contract must be APPROVED before LC can be requested
	if contract.ContractStatus != "APPROVED" {
		fmt.Printf("RequestLC ERROR: contract %s status is %s, must be APPROVED\n", contractID, contract.ContractStatus)
		return fmt.Errorf("RequestLC: contract %s must be APPROVED before LC request (current status: %s)", contractID, contract.ContractStatus)
	}
	fmt.Printf("RequestLC: Contract verified (status: APPROVED) and data loaded\n")

	// AUTO-MAP: Exporter ID from contract
	mappedExporterID := strings.TrimSpace(exporterID)
	if mappedExporterID == "" || mappedExporterID == "AUTO" {
		mappedExporterID = contract.ExporterID
		fmt.Printf("RequestLC: Auto-mapped exporterID from contract: %s\n", mappedExporterID)
	} else if mappedExporterID != contract.ExporterID {
		return fmt.Errorf("RequestLC: exporter %s does not own contract %s", mappedExporterID, contractID)
	}

	// AUTO-MAP: Amount and currency from contract
	mappedAmount := amount
	mappedCurrency := currency
	if mappedAmount == 0 || mappedAmount == 1 {
		mappedAmount = contract.TotalValue
		mappedCurrency = contract.Currency
		fmt.Printf("RequestLC: Auto-mapped amount and currency from contract: %f %s\n", mappedAmount, mappedCurrency)
	}

	// AUTO-MAP: Issuing bank (buyer's bank) and Advising bank (exporter's bank) from contract.
	// SEQ 9 (F6a fix): an explicitly supplied bank wins over the
	// contract-derived one — the LC request form's issuing/advising
	// banks are the banks the LC is actually opened/advised with, and
	// the PG mirror + API response already report them. Empty means
	// "derive from the contract", preserving the old behaviour for
	// callers that do not supply banks (e.g. the contract-approval
	// handoff, which passes the contract banks explicitly anyway).
	issuingBank := strings.TrimSpace(issuingBankArg)
	if issuingBank == "" {
		issuingBank = contract.BuyerBank // Buyer's bank opens the LC
	}
	advisingBank := strings.TrimSpace(advisingBankArg)
	if advisingBank == "" {
		advisingBank = contract.ExporterBank // Exporter's bank receives/advises the LC
	}

	// Fallback if banks not set in contract
	if issuingBank == "" {
		issuingBank = "Foreign Bank - " + contract.BuyerCountry
		fmt.Printf("RequestLC: Using fallback issuing bank: %s\n", issuingBank)
	} else if issuingBankArg != "" {
		fmt.Printf("RequestLC: Using explicit issuing bank: %s\n", issuingBank)
	} else {
		fmt.Printf("RequestLC: Auto-mapped issuing bank from contract: %s\n", issuingBank)
	}

	if advisingBank == "" {
		advisingBank = bankName // Use the bank name provided (Ethiopian bank)
		if advisingBank == "" {
			advisingBank = "Commercial Bank of Ethiopia"
		}
		fmt.Printf("RequestLC: Using fallback advising bank: %s\n", advisingBank)
	} else if advisingBankArg != "" {
		fmt.Printf("RequestLC: Using explicit advising bank: %s\n", advisingBank)
	} else {
		fmt.Printf("RequestLC: Auto-mapped advising bank from contract: %s\n", advisingBank)
	}

	// VALIDATION: Ensure issuing and advising banks are different
	if issuingBank == advisingBank {
		return fmt.Errorf("issuing bank and advising bank must be different institutions")
	}

	if mappedCurrency != contract.Currency {
		return fmt.Errorf("RequestLC: LC currency %s must match contract currency %s", mappedCurrency, contract.Currency)
	}
	if mappedAmount > contract.TotalValue {
		return fmt.Errorf("RequestLC: LC amount %.2f exceeds contract value %.2f", mappedAmount, contract.TotalValue)
	}

	// Verify exporter exists and holds an active export license.
	fmt.Printf("RequestLC: Verifying exporter %s exists...\n", mappedExporterID)
	exporter, err := c.ReadExporter(ctx, mappedExporterID)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to check exporter existence: %v\n", err)
		return fmt.Errorf("failed to check exporter existence: %v", err)
	}
	if exporter.LicenseStatus != "ACTIVE" {
		return fmt.Errorf("RequestLC: exporter license is %s, cannot request an LC", exporter.LicenseStatus)
	}

	// Check if LC already exists
	fmt.Printf("RequestLC: Checking if LC %s already exists...\n", lcID)
	existingLC, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to read LC: %v\n", err)
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if existingLC != nil {
		fmt.Printf("RequestLC ERROR: LC %s already exists\n", lcID)
		return fmt.Errorf("LC %s already exists", lcID)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to get tx timestamp: %v\n", err)
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Create LC with properly mapped banks
	// LEG 1 (F6a): beneficiary defaults to the exporter's company name
	// when the caller does not supply one, so the ledger never stores
	// an empty beneficiary for a requested LC.
	if strings.TrimSpace(beneficiary) == "" {
		beneficiary = exporter.CompanyName
	}
	lc := LetterOfCredit{
		LCID:         lcID,
		ContractID:   contractID,
		ExporterID:   mappedExporterID,
		IssuingBank:  issuingBank,  // Buyer's bank
		AdvisingBank: advisingBank, // Exporter's bank
		Beneficiary:  beneficiary,
		Amount:       mappedAmount,
		Currency:     mappedCurrency,
		Status:       "REQUESTED",
		ExpiryDate:   expiryDate,
		Terms:        terms,
		// SEQ 11 (E2E leg 1, F14): the form's shipping/payment fields
		// now reach the ledger instead of living PG-only.
		LatestShipmentDate: latestShipmentDate,
		PortOfLoading:      portOfLoading,
		PortOfDischarge:    portOfDischarge,
		PaymentTerms:       paymentTerms,
		RequestDate:        txTime,
		Documents:          []string{},
		CreatedAt:          txTime,
		UpdatedAt:          txTime,
	}

	lcJSON, err := json.Marshal(lc)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to marshal LC: %v\n", err)
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	fmt.Printf("RequestLC: Saving LC with IssuingBank=%s, AdvisingBank=%s\n", issuingBank, advisingBank)
	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		fmt.Printf("RequestLC ERROR: failed to save LC: %v\n", err)
		return err
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "lcId", OldValue: "", NewValue: lcID, DataType: "string"},
		{FieldName: "contractId", OldValue: "", NewValue: contractID, DataType: "string"},
		{FieldName: "amount", OldValue: "", NewValue: fmt.Sprintf("%.2f", mappedAmount), DataType: "number"},
		{FieldName: "status", OldValue: "", NewValue: "REQUESTED", DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  false, // NBE monitors, doesn't approve LCs
		UCP600Check:    true,  // LC follows UCP 600
		EUDRCompliance: contract.EUDRRequired,
		ICOCompliance:  true,
		ComplianceNote: "LC requested. Requires bank approval, then bank allocates forex under the active NBE ledger policy.",
	}

	err = c.CreateAuditLog(ctx, "CREATE", "LC", lcID, "", "REQUESTED", changes,
		"Letter of Credit requested by exporter", compliance)
	if err != nil {
		return fmt.Errorf("RequestLC: failed to create audit log: %w", err)
	}

	fmt.Printf("=== RequestLC completed: Issuing Bank (%s) ≠ Advising Bank (%s) ===\n", issuingBank, advisingBank)
	return nil
}

// ApproveLC - Bank approves the Letter of Credit and auto-triggers forex allocation
// AUTO-MAPS: Beneficiary name from exporter, validates bank separation
func (c *CoffeeContract) ApproveLC(ctx contractapi.TransactionContextInterface,
	lcID, issuingBank, beneficiaryBank, beneficiary string) error {

	fmt.Printf("=== ApproveLC called: lcID=%s ===\n", lcID)

	approverMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ApproveLC: failed to get approver MSP ID: %w", err)
	}
	if !isBankMSP(approverMSP) {
		return fmt.Errorf("ApproveLC: unauthorized - only bank members can approve LCs, got: %s", approverMSP)
	}
	// ✅ CAPTURE MSP IDENTITY of approver
	approverID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("ApproveLC: failed to get approver identity: %w", err)
	}

	fmt.Printf("ApproveLC: LC being approved by %s (MSP: %s)\n", approverID, approverMSP)

	// Read existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	previousStatus := lc.Status
	isAmendmentApproval := previousStatus == "AMENDED"
	if previousStatus != "REQUESTED" && !isAmendmentApproval {
		return fmt.Errorf("LC cannot be approved, current status: %s", lc.Status)
	}
	if isAmendmentApproval {
		if len(lc.Amendments) == 0 {
			return fmt.Errorf("ApproveLC: amended LC has no amendment to approve")
		}
		amendment := &lc.Amendments[len(lc.Amendments)-1]
		if amendment.Status != "PENDING" &&
			!(amendment.Status == "ACCEPTED" && amendment.RequestedBy == amendment.ApprovedBy) {
			return fmt.Errorf("ApproveLC: latest amendment is not pending checker approval")
		}
		if amendment.RequestedBy == approverID {
			return fmt.Errorf("ApproveLC: amendment maker and checker must be different Fabric identities")
		}
		amendment.Status = "APPROVED"
		amendment.ApprovedBy = approverID
		amendment.ApprovedByMSP = approverMSP
	}

	// AUTO-MAP: Fetch exporter data for beneficiary name if not provided
	mappedBeneficiary := beneficiary
	if mappedBeneficiary == "" || mappedBeneficiary == "AUTO" {
		exporterJSON, err := ctx.GetStub().GetState("EXPORTER_" + lc.ExporterID)
		if err == nil && exporterJSON != nil {
			var exporter Exporter
			if json.Unmarshal(exporterJSON, &exporter) == nil {
				mappedBeneficiary = exporter.CompanyName
				fmt.Printf("ApproveLC: Auto-mapped beneficiary from exporter: %s\n", mappedBeneficiary)
			}
		}
		if mappedBeneficiary == "" || mappedBeneficiary == "AUTO" {
			mappedBeneficiary = lc.ExporterID
		}
	}

	// Banks are already set in LC from RequestLC, keep them
	// Issuing bank and advising bank should remain as set during LC request

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Update LC
	lc.Status = "APPROVED"
	lc.Beneficiary = mappedBeneficiary
	lc.ApprovalDate = txTime.Format(time.RFC3339)
	lc.ApprovedBy = approverID     // ✅ Record WHO approved (X.509 cert)
	lc.ApprovedByMSP = approverMSP // ✅ Record approver's MSP
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("failed to save LC: %v", err)
	}

	fmt.Printf("ApproveLC: LC approved by %s with IssuingBank=%s, AdvisingBank=%s\n",
		approverMSP, lc.IssuingBank, lc.AdvisingBank)

	// NOTE: Forex allocation is now MANUAL via separate forex allocation tab
	// Banks must explicitly allocate forex in the Forex Allocations tab after LC approval
	fmt.Printf("ApproveLC: LC approved. Forex allocation must be done manually by bank.\n")

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: previousStatus, NewValue: "APPROVED", DataType: "string"},
		{FieldName: "beneficiary", OldValue: "", NewValue: mappedBeneficiary, DataType: "string"},
		{FieldName: "approvalDate", OldValue: "", NewValue: txTime.Format(time.RFC3339), DataType: "date"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  false, // Forex must be allocated manually by bank
		UCP600Check:    true,
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: "LC approved by bank. Bank must manually allocate forex in the Forex Allocations tab under the active NBE ledger policy.",
	}

	action := "APPROVE"
	auditReason := "Letter of Credit approved by bank. Forex allocation pending in Forex Allocations tab."
	if isAmendmentApproval {
		action = "APPROVE_AMENDMENT"
		auditReason = "Letter of Credit amendment approved by an independent bank checker."
	}
	err = c.CreateAuditLog(ctx, action, "LC", lcID, previousStatus, "APPROVED", changes,
		auditReason, compliance)
	if err != nil {
		return fmt.Errorf("ApproveLC: failed to create audit log: %w", err)
	}

	fmt.Printf("=== ApproveLC completed ===\n")
	return nil
}

// RejectLC rejects a pending letter of credit request. The signer must belong
// to the banking consortium MSP; the API-provided organization name is never
// used as proof of authority.
func (c *CoffeeContract) RejectLC(ctx contractapi.TransactionContextInterface,
	lcID, rejectionReason string) error {
	if err := ValidateID(lcID, "lcID"); err != nil {
		return fmt.Errorf("RejectLC: %w", err)
	}
	reason := strings.TrimSpace(rejectionReason)
	if len(reason) < 10 || len(reason) > MaxStringLen {
		return fmt.Errorf("RejectLC: rejection reason must be between 10 and %d characters", MaxStringLen)
	}

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RejectLC: failed to get MSP ID: %w", err)
	}
	if mspID != "BanksMSP" {
		return fmt.Errorf("RejectLC: unauthorized - only bank members can reject LC requests, got: %s", mspID)
	}
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("RejectLC: failed to get client identity: %w", err)
	}

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("RejectLC: failed to read LC: %w", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("RejectLC: LC %s does not exist", lcID)
	}
	var lc LetterOfCredit
	if err := json.Unmarshal(lcJSON, &lc); err != nil {
		return fmt.Errorf("RejectLC: failed to unmarshal LC: %w", err)
	}
	if lc.Status != "REQUESTED" {
		return fmt.Errorf("RejectLC: only REQUESTED LCs can be rejected, current status: %s", lc.Status)
	}

	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("RejectLC: failed to get transaction timestamp: %w", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()
	formattedTime := txTime.Format(time.RFC3339)
	lc.Status = "REJECTED"
	lc.RejectionReason = reason
	lc.RejectedBy = clientID
	lc.RejectedByMSP = mspID
	lc.RejectionDate = formattedTime
	lc.LastUpdatedBy = clientID
	lc.LastUpdatedByMSP = mspID
	lc.UpdatedAt = txTime

	updatedLC, err := json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("RejectLC: failed to marshal LC: %w", err)
	}
	if err := ctx.GetStub().PutState("LC_"+lcID, updatedLC); err != nil {
		return fmt.Errorf("RejectLC: failed to save LC: %w", err)
	}

	changes := []FieldChange{
		{FieldName: "status", OldValue: "REQUESTED", NewValue: "REJECTED", DataType: "string"},
		{FieldName: "rejectionReason", OldValue: "", NewValue: reason, DataType: "string"},
		{FieldName: "rejectedByMsp", OldValue: "", NewValue: mspID, DataType: "string"},
		{FieldName: "rejectionDate", OldValue: "", NewValue: formattedTime, DataType: "date"},
	}
	compliance := ComplianceMetadata{
		UCP600Check:    true,
		ComplianceNote: "LC request rejected by an authenticated bank consortium member.",
	}
	if err := c.CreateAuditLog(ctx, "REJECT", "LC", lcID, "REQUESTED", "REJECTED", changes, reason, compliance); err != nil {
		return fmt.Errorf("RejectLC: failed to create audit log: %w", err)
	}
	return nil
}

// IssueLC - Bank issues the Letter of Credit
func (c *CoffeeContract) IssueLC(ctx contractapi.TransactionContextInterface,
	lcID, terms string) error {

	// ✅ CAPTURE MSP IDENTITY of issuer
	issuerMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("IssueLC: failed to get issuer MSP ID: %w", err)
	}
	if !isBankMSP(issuerMSP) {
		return fmt.Errorf("IssueLC: unauthorized - only bank members can issue LCs, got: %s", issuerMSP)
	}

	issuerID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("IssueLC: failed to get issuer identity: %w", err)
	}

	fmt.Printf("IssueLC: LC being issued by %s (MSP: %s)\n", issuerID, issuerMSP)

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	if lc.Status != "APPROVED" {
		return fmt.Errorf("LC cannot be issued, current status: %s", lc.Status)
	}
	if lc.ApprovedBy == "" {
		return fmt.Errorf("IssueLC: LC %s has no recorded approver identity; approve it before issuance", lcID)
	}
	if lc.ApprovedBy == issuerID {
		return fmt.Errorf("IssueLC: approver and issuer must be different Fabric identities")
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	lc.Status = "ISSUED"
	lc.Terms = terms
	lc.IssueDate = txTime.Format(time.RFC3339)
	lc.IssuedBy = issuerID     // ✅ Record WHO issued (X.509 cert)
	lc.IssuedByMSP = issuerMSP // ✅ Record issuer's MSP
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return err
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: "APPROVED", NewValue: "ISSUED", DataType: "string"},
		{FieldName: "issueDate", OldValue: "", NewValue: txTime.Format(time.RFC3339), DataType: "date"},
		{FieldName: "terms", OldValue: "", NewValue: terms, DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    true, // LC follows UCP 600 documentary credit rules
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: "LC issued by bank, ready for shipment and payment",
	}

	err = c.CreateAuditLog(ctx, "ISSUE", "LC", lcID, "APPROVED", "ISSUED", changes,
		"Letter of Credit issued by bank", compliance)
	if err != nil {
		return fmt.Errorf("IssueLC: failed to create audit log: %w", err)
	}

	return nil
}

// ==================== STANDBY LETTER OF CREDIT (SBLC) ====================

// StandbyLetterOfCredit is a bank guarantee issued under UCP 600 /
// ISP98 (performance guarantee, advance-payment guarantee, bid bond,
// financial standby). It follows a request/checker/issuer workflow and
// lives under its own STANDBYLC_ key.
type StandbyLetterOfCredit struct {
	StandbyLCID     string    `json:"standbyLcId"`
	StandbyLCNumber string    `json:"standbyLcNumber"`
	ContractID      string    `json:"contractId"`
	ExporterID      string    `json:"exporterId"` // Derived from the contract
	IssuingBank     string    `json:"issuingBank"`
	AdvisingBank    string    `json:"advisingBank"`
	Beneficiary     string    `json:"beneficiary"`
	Applicant       string    `json:"applicant"`
	Amount          float64   `json:"amount"`
	Currency        string    `json:"currency"`
	Type            string    `json:"type"` // PERFORMANCE, ADVANCE_PAYMENT, BID_BOND, FINANCIAL
	Purpose         string    `json:"purpose"`
	Terms           string    `json:"terms"`
	Status          string    `json:"status"` // REQUESTED, APPROVED, ISSUED
	ExpiryDate      string    `json:"expiryDate"`
	IssueDate       string    `json:"issueDate"`
	IssuedBy        string    `json:"issuedBy"`    // X.509 certificate of issuer
	IssuedByMSP     string    `json:"issuedByMsp"` // MSP ID of issuer
	RequestedBy     string    `json:"requestedBy,omitempty" metadata:",optional"`
	RequestedByMSP  string    `json:"requestedByMsp,omitempty" metadata:",optional"`
	ApprovedBy      string    `json:"approvedBy,omitempty" metadata:",optional"`
	ApprovedByMSP   string    `json:"approvedByMsp,omitempty" metadata:",optional"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

var validStandbyLCTypes = map[string]bool{
	"PERFORMANCE": true, "ADVANCE_PAYMENT": true, "BID_BOND": true, "FINANCIAL": true,
}

// RequestStandbyLC - Bank maker requests a Standby Letter of Credit.
// SEQ 12 (smoothness round): this function did not exist before — the
// API's POST /banking/lc/standby/issue called it, the call failed on
// every peer ("LC standby does not exist" was the regular IssueLC path
// failing on the shadowed route; the standby call itself had no
// chaincode target at all), and the API swallowed the failure and
// returned a PG-only 201. A standby LC is now a real ledger document,
// created only by a bank MSP, only against a contract that exists and
// is APPROVED or COMPLETED (a guarantee under a contract that was
// never approved, or was rejected, is meaningless), with the exporter
// and banks derived from that contract when the caller does not supply
// them. Args: standbyLCID, standbyLCNumber, contractID, amount,
// currency, expiryDate, type, purpose, beneficiary, applicant, terms,
// issuingBank, advisingBank. The last three are optional (empty means
// the API default terms / the contract's banks).
func (c *CoffeeContract) RequestStandbyLC(ctx contractapi.TransactionContextInterface,
	standbyLCID, standbyLCNumber, contractID, amountStr, currency, expiryDate,
	standbyType, purpose, beneficiary, applicant, terms, issuingBankArg, advisingBankArg string) error {

	requesterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to get requester MSP ID: %w", err)
	}
	if !isBankMSP(requesterMSP) {
		return fmt.Errorf("RequestStandbyLC: unauthorized - only bank members can request standby LCs, got: %s", requesterMSP)
	}

	requesterID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to get requester identity: %w", err)
	}

	fmt.Printf("RequestStandbyLC: standby LC %s (%s) requested by %s (MSP: %s)\n", standbyLCID, standbyLCNumber, requesterID, requesterMSP)

	if err := ValidateID(standbyLCID, "standbyLCID"); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateID(standbyLCNumber, "standbyLCNumber"); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateID(contractID, "contractID"); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	amount, err := strconv.ParseFloat(amountStr, 64)
	if err != nil {
		return fmt.Errorf("IssueStandbyLC: invalid amount: %w", err)
	}
	if err := ValidateAmount(amount, "amount"); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateCurrency(currency); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateDate(expiryDate); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	standbyType = strings.ToUpper(strings.TrimSpace(standbyType))
	if !validStandbyLCTypes[standbyType] {
		return fmt.Errorf("IssueStandbyLC: invalid standby LC type %q (must be PERFORMANCE, ADVANCE_PAYMENT, BID_BOND or FINANCIAL)", standbyType)
	}
	if err := ValidateNonEmptyString(purpose, "purpose", MaxStringLen); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateNonEmptyString(beneficiary, "beneficiary", MaxStringLen); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateNonEmptyString(applicant, "applicant", MaxStringLen); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}
	if err := ValidateString(terms, "terms", MaxStringLen); err != nil {
		return fmt.Errorf("IssueStandbyLC: %w", err)
	}

	// No duplicate standby LC under this ID.
	existingJSON, err := ctx.GetStub().GetState("STANDBYLC_" + standbyLCID)
	if err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to read standby LC: %v", err)
	}
	if existingJSON != nil {
		return fmt.Errorf("IssueStandbyLC: standby LC %s already exists", standbyLCID)
	}

	// Check legacy records and reserve the number. Concurrent requests for
	// the same number conflict on this indexed key during Fabric MVCC
	// validation, while the range scan covers records created before indexing.
	numberIndexKey := "STANDBYLCNUM_" + standbyLCNumber
	existingNumber, err := ctx.GetStub().GetState(numberIndexKey)
	if err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to check standby LC number: %w", err)
	}
	if existingNumber != nil {
		return fmt.Errorf("RequestStandbyLC: standby LC number %s already exists", standbyLCNumber)
	}
	iterator, err := ctx.GetStub().GetStateByRange("STANDBYLC_", "STANDBYLC_\uffff")
	if err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to scan standby LCs: %w", err)
	}
	defer iterator.Close()
	for iterator.HasNext() {
		entry, err := iterator.Next()
		if err != nil {
			return fmt.Errorf("RequestStandbyLC: failed to read standby LC while checking its number: %w", err)
		}
		var existing StandbyLetterOfCredit
		if err := json.Unmarshal(entry.Value, &existing); err != nil {
			return fmt.Errorf("RequestStandbyLC: invalid standby LC ledger record %s: %w", entry.Key, err)
		}
		if existing.StandbyLCNumber == standbyLCNumber {
			return fmt.Errorf("RequestStandbyLC: standby LC number %s already exists", standbyLCNumber)
		}
	}

	// The contract must exist and be APPROVED or COMPLETED. A standby
	// LC guarantees performance under a live contract; REGISTERED (not
	// yet approved) and REJECTED contracts cannot carry one.
	contractJSON, err := ctx.GetStub().GetState("CONTRACT_" + contractID)
	if err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to read contract %s: %w", contractID, err)
	}
	if contractJSON == nil {
		return fmt.Errorf("IssueStandbyLC: contract %s does not exist", contractID)
	}
	var contract SalesContract
	if err := json.Unmarshal(contractJSON, &contract); err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to unmarshal contract: %v", err)
	}
	if contract.ContractStatus != "APPROVED" && contract.ContractStatus != "COMPLETED" {
		return fmt.Errorf("IssueStandbyLC: contract %s must be APPROVED or COMPLETED before a standby LC can be issued (current status: %s)", contractID, contract.ContractStatus)
	}

	issuingBank := strings.TrimSpace(issuingBankArg)
	if issuingBank == "" {
		issuingBank = contract.BuyerBank
	}
	advisingBank := strings.TrimSpace(advisingBankArg)
	if advisingBank == "" {
		advisingBank = contract.ExporterBank
	}
	if terms == "" {
		terms = "Payable on first written demand with beneficiary statement"
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to read Fabric transaction timestamp: %w", err)
	}

	standbyLC := StandbyLetterOfCredit{
		StandbyLCID:     standbyLCID,
		StandbyLCNumber: standbyLCNumber,
		ContractID:      contractID,
		ExporterID:      contract.ExporterID,
		IssuingBank:     issuingBank,
		AdvisingBank:    advisingBank,
		Beneficiary:     beneficiary,
		Applicant:       applicant,
		Amount:          amount,
		Currency:        currency,
		Type:            standbyType,
		Purpose:         purpose,
		Terms:           terms,
		Status:          "REQUESTED",
		ExpiryDate:      expiryDate,
		IssueDate:       "",
		IssuedBy:        "",
		IssuedByMSP:     "",
		RequestedBy:     requesterID,
		RequestedByMSP:  requesterMSP,
		CreatedAt:       txTime,
		UpdatedAt:       txTime,
	}

	standbyJSON, err := json.Marshal(standbyLC)
	if err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to marshal standby LC: %w", err)
	}
	if err := ctx.GetStub().PutState("STANDBYLC_"+standbyLCID, standbyJSON); err != nil {
		return fmt.Errorf("IssueStandbyLC: failed to save standby LC: %w", err)
	}
	if err := ctx.GetStub().PutState(numberIndexKey, []byte(standbyLCID)); err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to reserve standby LC number: %w", err)
	}

	changes := []FieldChange{
		{FieldName: "standbyLcId", OldValue: "", NewValue: standbyLCID, DataType: "string"},
		{FieldName: "standbyLcNumber", OldValue: "", NewValue: standbyLCNumber, DataType: "string"},
		{FieldName: "contractId", OldValue: "", NewValue: contractID, DataType: "string"},
		{FieldName: "amount", OldValue: "", NewValue: fmt.Sprintf("%.2f", amount), DataType: "number"},
		{FieldName: "type", OldValue: "", NewValue: standbyType, DataType: "string"},
		{FieldName: "status", OldValue: "", NewValue: "REQUESTED", DataType: "string"},
	}
	compliance := ComplianceMetadata{
		ECTACompliance: true,
		NBECompliance:  true,
		UCP600Check:    true, // Standby LC follows UCP 600 / ISP98
		EUDRCompliance: true,
		ICOCompliance:  true,
		ComplianceNote: "Standby Letter of Credit requested by bank maker and awaiting independent checker approval",
	}
	if err := c.CreateAuditLog(ctx, "REQUEST", "STANDBY_LC", standbyLCID, "", "REQUESTED", changes,
		"Standby Letter of Credit requested by bank maker", compliance); err != nil {
		return fmt.Errorf("RequestStandbyLC: failed to create audit log: %w", err)
	}

	fmt.Printf("=== RequestStandbyLC completed: standby LC %s (%s) awaits checker approval ===\n", standbyLCID, standbyLCNumber)
	return nil
}

// IssueStandbyLC is retained for compatibility but cannot bypass checker
// approval and distinct-signer issuance.
func (c *CoffeeContract) IssueStandbyLC(ctx contractapi.TransactionContextInterface,
	standbyLCID, standbyLCNumber, contractID, amountStr, currency, expiryDate,
	standbyType, purpose, beneficiary, applicant, terms, issuingBankArg, advisingBankArg string) error {
	return fmt.Errorf("IssueStandbyLC is disabled; use RequestStandbyLC, ApproveStandbyLC, and FinalizeStandbyLC")
}

func (c *CoffeeContract) ApproveStandbyLC(ctx contractapi.TransactionContextInterface, standbyLCID string) error {
	approverMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to get approver MSP ID: %w", err)
	}
	if !isBankMSP(approverMSP) {
		return fmt.Errorf("ApproveStandbyLC: only bank members may approve standby LCs, got: %s", approverMSP)
	}
	approverID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to get approver identity: %w", err)
	}

	key := "STANDBYLC_" + standbyLCID
	standbyJSON, err := ctx.GetStub().GetState(key)
	if err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to read standby LC: %w", err)
	}
	if standbyJSON == nil {
		return fmt.Errorf("ApproveStandbyLC: standby LC %s does not exist", standbyLCID)
	}

	var standbyLC StandbyLetterOfCredit
	if err := json.Unmarshal(standbyJSON, &standbyLC); err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to unmarshal standby LC: %w", err)
	}
	if standbyLC.Status != "REQUESTED" {
		return fmt.Errorf("ApproveStandbyLC: standby LC must be REQUESTED, current status: %s", standbyLC.Status)
	}
	if standbyLC.RequestedBy == "" {
		return fmt.Errorf("ApproveStandbyLC: standby LC has no recorded maker identity")
	}
	if standbyLC.RequestedBy == approverID {
		return fmt.Errorf("ApproveStandbyLC: maker and checker must be different Fabric identities")
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to read Fabric transaction timestamp: %w", err)
	}
	standbyLC.Status = "APPROVED"
	standbyLC.ApprovedBy = approverID
	standbyLC.ApprovedByMSP = approverMSP
	standbyLC.UpdatedAt = txTime
	updatedJSON, err := json.Marshal(standbyLC)
	if err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to marshal standby LC: %w", err)
	}
	if err := ctx.GetStub().PutState(key, updatedJSON); err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to save standby LC: %w", err)
	}

	changes := []FieldChange{
		{FieldName: "status", OldValue: "REQUESTED", NewValue: "APPROVED", DataType: "string"},
		{FieldName: "approvedBy", OldValue: "", NewValue: approverID, DataType: "string"},
	}
	compliance := ComplianceMetadata{
		NBECompliance:  true,
		UCP600Check:    true,
		ComplianceNote: "Standby Letter of Credit request approved by a checker independent of its maker.",
	}
	if err := c.CreateAuditLog(ctx, "APPROVE", "STANDBY_LC", standbyLCID, "REQUESTED", "APPROVED",
		changes, "Standby Letter of Credit approved by an independent bank checker", compliance); err != nil {
		return fmt.Errorf("ApproveStandbyLC: failed to create audit log: %w", err)
	}
	return nil
}

func (c *CoffeeContract) FinalizeStandbyLC(ctx contractapi.TransactionContextInterface, standbyLCID string) error {
	issuerMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to get issuer MSP ID: %w", err)
	}
	if !isBankMSP(issuerMSP) {
		return fmt.Errorf("FinalizeStandbyLC: only bank members may issue standby LCs, got: %s", issuerMSP)
	}
	issuerID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to get issuer identity: %w", err)
	}

	key := "STANDBYLC_" + standbyLCID
	standbyJSON, err := ctx.GetStub().GetState(key)
	if err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to read standby LC: %w", err)
	}
	if standbyJSON == nil {
		return fmt.Errorf("FinalizeStandbyLC: standby LC %s does not exist", standbyLCID)
	}

	var standbyLC StandbyLetterOfCredit
	if err := json.Unmarshal(standbyJSON, &standbyLC); err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to unmarshal standby LC: %w", err)
	}
	if standbyLC.Status != "APPROVED" {
		return fmt.Errorf("FinalizeStandbyLC: standby LC must be APPROVED, current status: %s", standbyLC.Status)
	}
	if standbyLC.ApprovedBy == "" {
		return fmt.Errorf("FinalizeStandbyLC: standby LC has no recorded checker identity")
	}
	if standbyLC.ApprovedBy == issuerID {
		return fmt.Errorf("FinalizeStandbyLC: checker and issuer must be different Fabric identities")
	}

	txTime, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to read Fabric transaction timestamp: %w", err)
	}
	standbyLC.Status = "ISSUED"
	standbyLC.IssueDate = txTime.Format(time.RFC3339)
	standbyLC.IssuedBy = issuerID
	standbyLC.IssuedByMSP = issuerMSP
	standbyLC.UpdatedAt = txTime
	updatedJSON, err := json.Marshal(standbyLC)
	if err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to marshal standby LC: %w", err)
	}
	if err := ctx.GetStub().PutState(key, updatedJSON); err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to save standby LC: %w", err)
	}

	changes := []FieldChange{
		{FieldName: "status", OldValue: "APPROVED", NewValue: "ISSUED", DataType: "string"},
		{FieldName: "issueDate", OldValue: "", NewValue: standbyLC.IssueDate, DataType: "date"},
		{FieldName: "issuedBy", OldValue: "", NewValue: issuerID, DataType: "string"},
	}
	compliance := ComplianceMetadata{
		NBECompliance:  true,
		UCP600Check:    true,
		ComplianceNote: "Standby Letter of Credit issued by an approver independent of its checker.",
	}
	if err := c.CreateAuditLog(ctx, "ISSUE", "STANDBY_LC", standbyLCID, "APPROVED", "ISSUED",
		changes, "Standby Letter of Credit issued by an independent bank approver", compliance); err != nil {
		return fmt.Errorf("FinalizeStandbyLC: failed to create audit log: %w", err)
	}
	return nil
}

// GetStandbyLC - Read a Standby Letter of Credit by its standby LC ID.
func (c *CoffeeContract) GetStandbyLC(ctx contractapi.TransactionContextInterface,
	standbyLCID string) (*StandbyLetterOfCredit, error) {

	standbyJSON, err := ctx.GetStub().GetState("STANDBYLC_" + standbyLCID)
	if err != nil {
		return nil, fmt.Errorf("failed to read standby LC: %v", err)
	}
	if standbyJSON == nil {
		return nil, fmt.Errorf("standby LC %s does not exist", standbyLCID)
	}

	var standbyLC StandbyLetterOfCredit
	if err := json.Unmarshal(standbyJSON, &standbyLC); err != nil {
		return nil, fmt.Errorf("failed to unmarshal standby LC: %v", err)
	}
	return &standbyLC, nil
}

// QueryAllStandbyLCs - List all Standby Letters of Credit on the ledger.
func (c *CoffeeContract) QueryAllStandbyLCs(ctx contractapi.TransactionContextInterface) ([]*StandbyLetterOfCredit, error) {
	queryString := `{
		"selector": {
			"$and": [
				{"standbyLcId": {"$exists": true}},
				{"_id": {"$regex": "^STANDBYLC_"}}
			]
		},
		"limit": 1000
	}`

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("QueryAllStandbyLCs: failed to query standby LCs: %w", err)
	}
	defer resultsIterator.Close()

	var standbyLCs []*StandbyLetterOfCredit
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("QueryAllStandbyLCs: failed to iterate: %v", err)
		}
		var standbyLC StandbyLetterOfCredit
		if err := json.Unmarshal(queryResponse.Value, &standbyLC); err != nil {
			continue // Skip invalid documents
		}
		standbyLCs = append(standbyLCs, &standbyLC)
	}
	if standbyLCs == nil {
		standbyLCs = []*StandbyLetterOfCredit{}
	}
	return standbyLCs, nil
}

// CreateAndIssueLC is retained for compatibility but disabled because every
// LC must pass through checker approval before issuance.
func (c *CoffeeContract) CreateAndIssueLC(ctx contractapi.TransactionContextInterface,
	lcID, contractID, exporterID, issuingBank, advisingBank, beneficiary, applicant,
	amountStr, currency, expiryDate, latestShipmentDate, portOfLoading, portOfDischarge,
	paymentTerms, partialShipmentStr, transhipmentStr string) error {
	return fmt.Errorf("CreateAndIssueLC is disabled; create the LC through RequestLC, then require ApproveLC and IssueLC")
}

// ReadLC - Get Letter of Credit details
func (c *CoffeeContract) ReadLC(ctx contractapi.TransactionContextInterface,
	lcID string) (*LetterOfCredit, error) {

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return nil, fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return nil, fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return nil, fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	// Ensure Amendments is never nil (backward compatibility)
	if lc.Amendments == nil {
		lc.Amendments = []LCAmendment{}
	}
	// Ensure Discrepancies is never nil
	if lc.Discrepancies == nil {
		lc.Discrepancies = []LCDiscrepancy{}
	}
	// Ensure Documents is never nil (backward compatibility)
	if lc.Documents == nil {
		lc.Documents = []string{}
	}

	return &lc, nil
}

// UpdateLCStatus only supports status transitions that are not governed by a
// dedicated lifecycle method. Amendment re-issuance must pass checker approval
// and IssueLC's distinct-signer check.
var validLCTransitions = map[string]map[string]bool{}

func validateLCStatusTransition(currentStatus, newStatus string) error {
	if !validLCTransitions[currentStatus][newStatus] {
		return fmt.Errorf("invalid LC status transition from %s to %s", currentStatus, newStatus)
	}
	return nil
}

func (c *CoffeeContract) UpdateLCStatus(ctx contractapi.TransactionContextInterface,
	lcID, newStatus string) error {

	// ✅ CAPTURE MSP IDENTITY of updater
	updaterMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("UpdateLCStatus: failed to get updater MSP ID: %w", err)
	}
	if updaterMSP != "BanksMSP" && updaterMSP != "NBEMSP" {
		return fmt.Errorf("UpdateLCStatus: unauthorized - only bank or NBE members can update LC status, got: %s", updaterMSP)
	}

	updaterID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		updaterID = updaterMSP // Fallback to MSP if cert not available
	}

	newStatus = strings.ToUpper(strings.TrimSpace(newStatus))

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}
	previousStatus := lc.Status
	if previousStatus == "AMENDED" && newStatus == "ISSUED" {
		return fmt.Errorf("UpdateLCStatus: amended LC must receive checker approval and use IssueLC")
	}
	if err := validateLCStatusTransition(previousStatus, newStatus); err != nil {
		return fmt.Errorf("UpdateLCStatus: %w", err)
	}

	lc.Status = newStatus
	if newStatus == "UTILIZED" {
		// Get transaction timestamp
		txTimestamp, err := ctx.GetStub().GetTxTimestamp()
		if err != nil {
			return fmt.Errorf("failed to get tx timestamp: %v", err)
		}
		txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()
		lc.UtilizationDate = txTime.Format(time.RFC3339)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()
	lc.LastUpdatedBy = updaterID     // ✅ Record WHO updated (X.509 cert)
	lc.LastUpdatedByMSP = updaterMSP // ✅ Record updater's MSP
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("failed to save LC: %v", err)
	}

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: previousStatus, NewValue: newStatus, DataType: "string"},
		{FieldName: "lastUpdatedBy", OldValue: "", NewValue: updaterID, DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: false,
		NBECompliance:  true, // NBE monitors LC lifecycle
		UCP600Check:    true, // UCP 600 rules apply
		EUDRCompliance: false,
		ICOCompliance:  false,
		ComplianceNote: fmt.Sprintf("LC status updated by %s from %s to %s", updaterMSP, previousStatus, newStatus),
	}

	auditErr := c.CreateAuditLog(ctx, "UPDATE", "LC", lcID, previousStatus, newStatus, changes,
		fmt.Sprintf("LC status updated to %s by %s", newStatus, updaterMSP), compliance)
	if auditErr != nil {
		return fmt.Errorf("UpdateLCStatus: failed to create audit log: %w", auditErr)
	}

	return nil
}

// AmendLC - Amend Letter of Credit (amount, expiry date, terms)
// Common amendments per UCP 600 Article 10
func (c *CoffeeContract) AmendLC(ctx contractapi.TransactionContextInterface,
	lcID, amendmentReason, newAmountStr, newExpiryDate, newTerms, amendedBy string) error {
	amenderMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("AmendLC: failed to get amender MSP ID: %w", err)
	}
	if !isBankMSP(amenderMSP) {
		return fmt.Errorf("AmendLC: unauthorized - only bank members can request LC amendments, got: %s", amenderMSP)
	}
	amenderID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("AmendLC: failed to get amender identity: %w", err)
	}
	amendmentReason = strings.TrimSpace(amendmentReason)
	if amendmentReason == "" || len(amendmentReason) > MaxStringLen {
		return fmt.Errorf("AmendLC: amendment reason is required and cannot exceed %d characters", MaxStringLen)
	}
	amendedBy = amenderID

	// Read existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	// Can only amend LCs in ISSUED status
	if lc.Status != "ISSUED" {
		return fmt.Errorf("cannot amend LC in status %s - must be ISSUED", lc.Status)
	}

	// Get transaction timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Track what changed
	var changesDescription string

	// Update amount if provided
	if newAmountStr != "" {
		newAmount, err := strconv.ParseFloat(newAmountStr, 64)
		if err != nil {
			return fmt.Errorf("invalid amount: %v", err)
		}
		if newAmount <= 0 {
			return fmt.Errorf("amount must be positive")
		}
		changesDescription += fmt.Sprintf("Amount changed from %.2f to %.2f %s; ", lc.Amount, newAmount, lc.Currency)
		lc.Amount = newAmount
	}

	// Update expiry date if provided
	if newExpiryDate != "" {
		// Validate date format
		_, err := time.Parse("2006-01-02", newExpiryDate)
		if err != nil {
			return fmt.Errorf("invalid expiry date format (use YYYY-MM-DD): %v", err)
		}
		changesDescription += fmt.Sprintf("Expiry changed from %s to %s; ", lc.ExpiryDate, newExpiryDate)
		lc.ExpiryDate = newExpiryDate
	}

	// Update terms if provided
	if newTerms != "" {
		changesDescription += fmt.Sprintf("Terms updated; ")
		lc.Terms = newTerms
	}

	// Amendments remain pending until an independent checker approves them.
	amendment := LCAmendment{
		AmendmentNo:   lc.AmendmentCount + 1,
		AmendmentDate: txTime,
		Changes:       changesDescription,
		Status:        "PENDING",
		RequestedBy:   amendedBy,
	}

	// Add amendment to history
	lc.Amendments = append(lc.Amendments, amendment)
	lc.AmendmentCount = lc.AmendmentCount + 1
	// The amended LC returns to APPROVED only after an independent checker
	// approves the latest amendment; issuance then uses IssueLC.
	lc.Status = "AMENDED"
	lc.UpdatedAt = txTime

	// Save amended LC
	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("failed to save amended LC: %v", err)
	}

	// Create audit log entry
	auditEntry := map[string]interface{}{
		"action":       "LC_AMENDED",
		"lcID":         lcID,
		"amendedBy":    amendedBy,
		"reason":       amendmentReason,
		"amendmentNum": len(lc.Amendments),
		"timestamp":    txTime.Format(time.RFC3339),
	}

	auditJSON, _ := json.Marshal(auditEntry)
	fmt.Printf("LC Amendment: %s\n", string(auditJSON))

	// ✅ CREATE CRYPTOGRAPHIC AUDIT TRAIL
	changes := []FieldChange{
		{FieldName: "status", OldValue: "ISSUED", NewValue: "AMENDED", DataType: "string"},
		{FieldName: "amendmentCount", OldValue: fmt.Sprintf("%d", lc.AmendmentCount-1), NewValue: fmt.Sprintf("%d", lc.AmendmentCount), DataType: "number"},
		{FieldName: "changes", OldValue: "", NewValue: changesDescription, DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: false,
		NBECompliance:  true,
		UCP600Check:    true, // UCP 600 Article 10 governs amendments
		EUDRCompliance: false,
		ICOCompliance:  false,
		ComplianceNote: fmt.Sprintf("LC amendment #%d: %s", lc.AmendmentCount, amendmentReason),
	}

	auditErr := c.CreateAuditLog(ctx, "AMEND", "LC", lcID, "ISSUED", "AMENDED", changes,
		fmt.Sprintf("LC amended by %s: %s", amendedBy, amendmentReason), compliance)
	if auditErr != nil {
		return fmt.Errorf("AmendLC: failed to create audit log: %w", auditErr)
	}

	return nil
}

// QueryLCsByExporter - Get all LCs for an exporter
func (c *CoffeeContract) QueryLCsByExporter(ctx contractapi.TransactionContextInterface,
	exporterID string) ([]*LetterOfCredit, error) {

	return c.queryLCs(ctx, fmt.Sprintf(`{"exporterId":"%s"}`, exporterID))
}

// QueryAllLCs - Get all Letters of Credit (optimized with CouchDB selector)
func (c *CoffeeContract) QueryAllLCs(ctx contractapi.TransactionContextInterface) ([]*LetterOfCredit, error) {
	// Use CouchDB rich query to filter only actual LC documents (not audit logs)
	// This is much faster than GetStateByRange which iterates through all keys
	// NOTE: the _id scope is ^LC_ (every LC key is "LC_"+lcID), NOT ^LC_LC:
	// LC keys are "LC_"+lcID and lcIDs do not all start with "LC-" (e.g.
	// key LC_REMFIX-LC-1794473995447, lcId REMFIX-LC-1794473995447), so
	// ^LC_LC silently dropped that LC. Same widening as queryLCs below.
	queryString := `{
		"selector": {
			"$and": [
				{"lcId": {"$exists": true}},
				{"_id": {"$regex": "^LC_"}}
			]
		},
		"limit": 1000
	}`

	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		// Fallback to GetStateByRange if rich query fails
		return c.queryLCsByRange(ctx)
	}
	defer resultsIterator.Close()

	var lcs []*LetterOfCredit
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var lc LetterOfCredit
		err = json.Unmarshal(queryResponse.Value, &lc)
		if err != nil {
			continue // Skip invalid documents
		}

		// Ensure Amendments is never nil (backward compatibility)
		if lc.Amendments == nil {
			lc.Amendments = []LCAmendment{}
		}
		// Ensure Discrepancies is never nil
		if lc.Discrepancies == nil {
			lc.Discrepancies = []LCDiscrepancy{}
		}
		// Ensure Documents is never nil (backward compatibility)
		if lc.Documents == nil {
			lc.Documents = []string{}
		}

		lcs = append(lcs, &lc)
	}

	return lcs, nil
}

// queryLCsByRange - Fallback method using GetStateByRange
// Range is "LC_".."LC_~" (all LC keys), matching the ^LC_ selector above —
// the old "LC_LC".."LC_LC~" range dropped LCs whose lcId lacks the "LC-" prefix.
func (c *CoffeeContract) queryLCsByRange(ctx contractapi.TransactionContextInterface) ([]*LetterOfCredit, error) {
	resultsIterator, err := ctx.GetStub().GetStateByRange("LC_", "LC_~")
	if err != nil {
		return nil, fmt.Errorf("failed to query all LCs: %v", err)
	}
	defer resultsIterator.Close()

	var lcs []*LetterOfCredit
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var lc LetterOfCredit
		err = json.Unmarshal(queryResponse.Value, &lc)
		if err != nil {
			continue
		}

		// Ensure arrays are never nil
		if lc.Amendments == nil {
			lc.Amendments = []LCAmendment{}
		}
		if lc.Discrepancies == nil {
			lc.Discrepancies = []LCDiscrepancy{}
		}
		if lc.Documents == nil {
			lc.Documents = []string{}
		}

		lcs = append(lcs, &lc)
	}

	return lcs, nil
}

// QueryLCsByStatus - Get all LCs with specific status
func (c *CoffeeContract) QueryLCsByStatus(ctx contractapi.TransactionContextInterface,
	status string) ([]*LetterOfCredit, error) {

	return c.queryLCs(ctx, fmt.Sprintf(`{"status":"%s"}`, status))
}

// LCExists - Check if LC exists
func (c *CoffeeContract) LCExists(ctx contractapi.TransactionContextInterface,
	lcID string) (bool, error) {

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return false, fmt.Errorf("failed to read LC: %v", err)
	}
	return lcJSON != nil, nil
}

// DeleteLC - Delete a Letter of Credit (ADMIN ONLY - for fixing duplicates)
// ⚠️ WARNING: This is a destructive operation. Use only for cleanup.
func (c *CoffeeContract) DeleteLC(ctx contractapi.TransactionContextInterface, lcID string) error {
	// ✅ CAPTURE MSP IDENTITY - Only BANKS or ECTA can delete
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("DeleteLC: failed to get MSP ID: %w", err)
	}

	// Only BANKS or ECTA can delete LCs (for cleanup purposes)
	if mspID != "BanksMSP" && mspID != "ECTAMSP" && mspID != "NBEMSP" {
		return fmt.Errorf("DeleteLC: only Banks, ECTA, or NBE can delete LCs (for duplicate cleanup), got: %s", mspID)
	}

	fmt.Printf("=== DeleteLC called by %s: lcID=%s ===\n", mspID, lcID)

	// Check if LC exists
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	// Parse LC to log details before deletion
	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	fmt.Printf("DeleteLC: Deleting LC %s (Status: %s, Contract: %s, Amount: %.2f %s)\n",
		lcID, lc.Status, lc.ContractID, lc.Amount, lc.Currency)

	// Delete the LC
	err = ctx.GetStub().DelState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to delete LC: %v", err)
	}

	// ✅ CREATE AUDIT LOG for deletion
	changes := []FieldChange{
		{FieldName: "lcId", OldValue: lcID, NewValue: "DELETED", DataType: "string"},
		{FieldName: "status", OldValue: lc.Status, NewValue: "DELETED", DataType: "string"},
	}

	compliance := ComplianceMetadata{
		ECTACompliance: false,
		NBECompliance:  false,
		UCP600Check:    false,
		EUDRCompliance: false,
		ICOCompliance:  false,
		ComplianceNote: fmt.Sprintf("LC deleted by %s for duplicate cleanup", mspID),
	}

	err = c.CreateAuditLog(ctx, "DELETE", "LC", lcID, lc.Status, "DELETED", changes,
		fmt.Sprintf("LC deleted by %s (duplicate cleanup)", mspID), compliance)
	if err != nil {
		return fmt.Errorf("DeleteLC: failed to create audit log: %w", err)
	}

	fmt.Printf("=== DeleteLC completed: %s ===\n", lcID)
	return nil
}

// Helper function for querying LCs.
//
// Every rich query is scoped to LC_ keys: a bare {"contractId": ...}
// selector also matches the contract itself and its forex allocations,
// and unmarshalling one of those as LetterOfCredit silently yields a
// zero-value "LC" (encoding/json ignores unknown fields and leaves
// missing fields at their zero values), so QueryLCsByContract returned
// ghost records with empty lcId and amount 0 alongside the real LCs.
// The _id scope follows the pattern already used by QueryAllLCs
// (banking.go) and the permit queries (permit.go, commit facc5e9d).
// A row that still fails to unmarshal is skipped, as in QueryAllLCs,
// so one bad row can never fail the list.
func (c *CoffeeContract) queryLCs(ctx contractapi.TransactionContextInterface,
	conditions string) ([]*LetterOfCredit, error) {

	queryString := fmt.Sprintf(`{"selector":{"$and":[{"_id":{"$regex":"^LC_"}},{"lcId":{"$exists":true}},%s]}}`, conditions)
	resultsIterator, err := ctx.GetStub().GetQueryResult(queryString)
	if err != nil {
		return nil, fmt.Errorf("failed to query LCs: %v", err)
	}
	defer resultsIterator.Close()

	var lcs []*LetterOfCredit
	for resultsIterator.HasNext() {
		queryResponse, err := resultsIterator.Next()
		if err != nil {
			return nil, fmt.Errorf("failed to iterate: %v", err)
		}

		var lc LetterOfCredit
		err = json.Unmarshal(queryResponse.Value, &lc)
		if err != nil {
			continue // Skip invalid documents
		}

		// Ensure arrays are never nil (backward compatibility)
		if lc.Amendments == nil {
			lc.Amendments = []LCAmendment{}
		}
		if lc.Discrepancies == nil {
			lc.Discrepancies = []LCDiscrepancy{}
		}
		if lc.Documents == nil {
			lc.Documents = []string{}
		}

		lcs = append(lcs, &lc)
	}

	return lcs, nil
}

// ExamineLCDocuments is retained as a compatibility entrypoint, but the old
// LC-only review is disabled. LC readiness can only advance when the bank
// verifies the exporter's linked payment-document submission.
func (c *CoffeeContract) ExamineLCDocuments(ctx contractapi.TransactionContextInterface,
	lcID string, compliant string, discrepancies string, examinationDate string, examiner string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ExamineLCDocuments: failed to get examiner MSP ID: %w", err)
	}
	if !isBankMSP(actorMSP) {
		return fmt.Errorf("ExamineLCDocuments: unauthorized - only bank members can examine LC documents, got: %s", actorMSP)
	}
	if err := ValidateID(lcID, "lcID"); err != nil {
		return fmt.Errorf("ExamineLCDocuments: %w", err)
	}
	return fmt.Errorf("ExamineLCDocuments: disabled; review the exporter's submitted payment documents with VerifyPaymentDocuments")
}

// ReleaseLCPayment is retained only as a compatibility endpoint. Creating a
// payment from an LC alone loses the exporter shipment link; all releases must
// advance the verified payment created by the exporter payment workflow.
func (c *CoffeeContract) ReleaseLCPayment(ctx contractapi.TransactionContextInterface,
	lcID string, amount string, currency string, paymentDate string, payingBank string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ReleaseLCPayment: failed to get bank MSP ID: %w", err)
	}
	if actorMSP != "BanksMSP" {
		return fmt.Errorf("ReleaseLCPayment: unauthorized - only BanksMSP can release LC payments, got: %s", actorMSP)
	}
	return fmt.Errorf("ReleaseLCPayment: LC-only payment creation is disabled; release the exporter-initiated verified payment with ReleasePaymentForLC")
}

// ReleasePaymentForLC advances an already-created exporter shipment payment.
// It links the bank's LC release to that same payment record instead of
// creating a second PAY_<lcID> record beside PAY-<shipmentID>.
func (c *CoffeeContract) ReleasePaymentForLC(ctx contractapi.TransactionContextInterface,
	lcID, paymentID, amount, currency, paymentDate, payingBank string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to get bank MSP ID: %w", err)
	}
	if actorMSP != "BanksMSP" {
		return fmt.Errorf("ReleasePaymentForLC: unauthorized - only BanksMSP can release LC payments, got: %s", actorMSP)
	}
	if err := ValidateID(lcID, "lcID"); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	if err := ValidateID(paymentID, "paymentID"); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	amountValue, err := strconv.ParseFloat(amount, 64)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: invalid amount: %w", err)
	}
	if err := ValidateAmount(amountValue, "amount"); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	if err := ValidateCurrency(currency); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	if err := ValidateNonEmptyString(paymentDate, "paymentDate", MaxStringLen); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	if err := ValidateNonEmptyString(payingBank, "payingBank", MaxStringLen); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: %w", err)
	}
	ledgerNow, err := ledgerTransactionTime(ctx)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to read Fabric transaction timestamp: %w", err)
	}

	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to read LC %s: %w", lcID, err)
	}
	if lcJSON == nil {
		return fmt.Errorf("ReleasePaymentForLC: LC %s does not exist", lcID)
	}
	var lc LetterOfCredit
	if err := json.Unmarshal(lcJSON, &lc); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to unmarshal LC: %w", err)
	}
	if lc.Status != "UTILIZED" {
		return fmt.Errorf("ReleasePaymentForLC: LC must be UTILIZED before payment release, current status: %s", lc.Status)
	}
	if !strings.EqualFold(strings.TrimSpace(currency), strings.TrimSpace(lc.Currency)) {
		return fmt.Errorf("ReleasePaymentForLC: payment currency %s does not match LC currency %s", currency, lc.Currency)
	}
	if amountValue > lc.Amount {
		return fmt.Errorf("ReleasePaymentForLC: payment amount (%.2f) exceeds LC amount (%.2f)", amountValue, lc.Amount)
	}
	// Recheck the allocation at release time as well as during document
	// submission. Release must consume the same NBE-approved allocation that
	// authorized the exporter payment.
	forexKey := "FOREX_FOREX_" + lcID + "_REQUEST"
	forexJSON, err := ctx.GetStub().GetState(forexKey)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to read linked NBE forex allocation: %w", err)
	}
	if forexJSON == nil {
		return fmt.Errorf("ReleasePaymentForLC: linked NBE forex allocation does not exist")
	}
	var forex ForexAllocation
	if err := json.Unmarshal(forexJSON, &forex); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to decode linked NBE forex allocation: %w", err)
	}
	if forex.Status != "ALLOCATED" || forex.LCID != lcID || forex.ContractID != lc.ContractID || forex.ExporterID != lc.ExporterID {
		return fmt.Errorf("ReleasePaymentForLC: linked NBE forex allocation must be ALLOCATED and match LC %s", lcID)
	}
	if !strings.EqualFold(strings.TrimSpace(forex.Currency), strings.TrimSpace(currency)) || forex.AllocatedAmount+0.01 < amountValue {
		return fmt.Errorf("ReleasePaymentForLC: linked NBE forex allocation does not cover the payment amount and currency")
	}
	if forex.ExchangeRate <= 0 || forex.RetentionRate < 0 || forex.RetentionRate > 100 || strings.TrimSpace(forex.NBEApprovalRef) == "" {
		return fmt.Errorf("ReleasePaymentForLC: linked NBE forex allocation is missing valid rate, retention, or approval terms")
	}
	if strings.TrimSpace(forex.ExchangeRateID) == "" || strings.TrimSpace(forex.RetentionPolicyID) == "" {
		return fmt.Errorf("ReleasePaymentForLC: linked forex allocation must retain its NBE rate and policy snapshot IDs")
	}
	if forex.ExchangeRateID != "" {
		rateJSON, err := ctx.GetStub().GetState("RATE_" + forex.ExchangeRateID)
		if err != nil {
			return fmt.Errorf("ReleasePaymentForLC: failed to read allocated NBE rate snapshot: %w", err)
		}
		if rateJSON == nil {
			return fmt.Errorf("ReleasePaymentForLC: allocated NBE rate snapshot %s does not exist", forex.ExchangeRateID)
		}
		var rate ExchangeRate
		if err := json.Unmarshal(rateJSON, &rate); err != nil {
			return fmt.Errorf("ReleasePaymentForLC: failed to decode allocated NBE rate: %w", err)
		}
		if !strings.EqualFold(rate.Currency, forex.Currency) || math.Abs(rate.MidRate-forex.ExchangeRate) > 0.0001 {
			return fmt.Errorf("ReleasePaymentForLC: allocated NBE rate snapshot does not match the stored currency and rate")
		}
	}
	if forex.RetentionPolicyID != "" {
		policyJSON, err := ctx.GetStub().GetState("POLICY_" + forex.RetentionPolicyID)
		if err != nil {
			return fmt.Errorf("ReleasePaymentForLC: failed to read allocated NBE policy snapshot: %w", err)
		}
		if policyJSON == nil {
			return fmt.Errorf("ReleasePaymentForLC: allocated NBE policy snapshot %s does not exist", forex.RetentionPolicyID)
		}
		var policy RetentionPolicy
		if err := json.Unmarshal(policyJSON, &policy); err != nil {
			return fmt.Errorf("ReleasePaymentForLC: failed to decode allocated NBE policy: %w", err)
		}
		if policy.CommodityType != "COFFEE" || math.Abs(policy.RetentionRate-forex.RetentionRate) > 0.0001 {
			return fmt.Errorf("ReleasePaymentForLC: allocated NBE policy snapshot does not match the stored retention terms")
		}
	}

	paymentJSON, err := ctx.GetStub().GetState("PAYMENT_" + paymentID)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to read payment %s: %w", paymentID, err)
	}
	if paymentJSON == nil {
		return fmt.Errorf("ReleasePaymentForLC: payment %s does not exist", paymentID)
	}
	var payment PaymentSettlement
	if err := json.Unmarshal(paymentJSON, &payment); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to unmarshal payment: %w", err)
	}
	if payment.LCID != lcID {
		return fmt.Errorf("ReleasePaymentForLC: payment %s belongs to LC %s, not %s", paymentID, payment.LCID, lcID)
	}
	if payment.ContractID != lc.ContractID || payment.ExporterID != lc.ExporterID {
		return fmt.Errorf("ReleasePaymentForLC: payment %s contract/exporter does not match LC %s", paymentID, lcID)
	}
	if strings.TrimSpace(payment.ShipmentID) == "" {
		return fmt.Errorf("ReleasePaymentForLC: payment %s is not linked to a shipment", paymentID)
	}
	if paymentID != "PAY-"+payment.ShipmentID {
		return fmt.Errorf("ReleasePaymentForLC: payment %s does not use the canonical ID for shipment %s", paymentID, payment.ShipmentID)
	}
	shipment, err := c.ReadShipment(ctx, payment.ShipmentID)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to read linked shipment %s: %w", payment.ShipmentID, err)
	}
	if shipment.Status != "DELIVERED" || shipment.ContractID != payment.ContractID || shipment.ExporterID != payment.ExporterID {
		return fmt.Errorf("ReleasePaymentForLC: linked shipment %s must be DELIVERED and match the payment contract/exporter", payment.ShipmentID)
	}
	if lc.ShipmentID != payment.ShipmentID {
		return fmt.Errorf("ReleasePaymentForLC: LC shipment %s does not match payment shipment %s", lc.ShipmentID, payment.ShipmentID)
	}
	if payment.Status != "VERIFIED" {
		return fmt.Errorf("ReleasePaymentForLC: payment %s must be VERIFIED before release, current status: %s", paymentID, payment.Status)
	}
	if math.Abs(payment.Amount-amountValue) > 0.01 {
		return fmt.Errorf("ReleasePaymentForLC: amount %.2f does not match verified payment amount %.2f", amountValue, payment.Amount)
	}
	if !strings.EqualFold(strings.TrimSpace(payment.Currency), strings.TrimSpace(currency)) {
		return fmt.Errorf("ReleasePaymentForLC: currency %s does not match verified payment currency %s", currency, payment.Currency)
	}

	// Refuse the legacy bridge ID if it already exists as a different payment.
	legacyID := "PAY_" + lcID
	if legacyID != paymentID {
		legacyPayment, err := ctx.GetStub().GetState("PAYMENT_" + legacyID)
		if err != nil {
			return fmt.Errorf("ReleasePaymentForLC: failed to check legacy payment %s: %w", legacyID, err)
		}
		if legacyPayment != nil {
			return fmt.Errorf("ReleasePaymentForLC: legacy payment %s already exists for this LC", legacyID)
		}
	}

	actorID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		actorID = actorMSP
	}
	oldLCStatus := lc.Status
	oldPaymentStatus := payment.Status
	lc.Status = "PAYMENT_RELEASED"
	lc.UtilizationDate = paymentDate
	lc.UpdatedAt = ledgerNow
	payment.PayingBank = payingBank
	payment.PaymentDate = paymentDate
	payment.ReleasedBy = actorID
	payment.ReleasedByMSP = actorMSP
	payment.ReleasedAt = ledgerNow.Format(time.RFC3339Nano)
	payment.UpdatedAt = ledgerNow

	paymentJSON, err = json.Marshal(payment)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to marshal payment: %w", err)
	}
	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to marshal LC: %w", err)
	}
	if err := ctx.GetStub().PutState("PAYMENT_"+paymentID, paymentJSON); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to update payment: %w", err)
	}
	if err := ctx.GetStub().PutState("LC_"+lcID, lcJSON); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to update LC: %w", err)
	}
	if err := c.CreateAuditLog(ctx, "RELEASE_PAYMENT", "LC", lcID, oldLCStatus, "PAYMENT_RELEASED", []FieldChange{
		{FieldName: "status", OldValue: oldLCStatus, NewValue: "PAYMENT_RELEASED", DataType: "string"},
		{FieldName: "paymentId", OldValue: "", NewValue: paymentID, DataType: "string"},
		{FieldName: "amount", OldValue: "", NewValue: amount, DataType: "number"},
		{FieldName: "currency", OldValue: "", NewValue: currency, DataType: "string"},
		{FieldName: "releasedBy", OldValue: "", NewValue: actorID, DataType: "string"},
	}, fmt.Sprintf("Existing shipment payment %s released for LC %s by %s", paymentID, lcID, payingBank), ComplianceMetadata{UCP600Check: true}); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to create LC audit log: %w", err)
	}
	if err := c.CreateAuditLog(ctx, "RELEASE_PAYMENT", "PAYMENT", paymentID, oldPaymentStatus, payment.Status, []FieldChange{
		{FieldName: "paymentDate", OldValue: "", NewValue: paymentDate, DataType: "date"},
		{FieldName: "payingBank", OldValue: "", NewValue: payingBank, DataType: "string"},
		{FieldName: "releasedBy", OldValue: "", NewValue: actorID, DataType: "string"},
	}, fmt.Sprintf("Payment %s released by %s", paymentID, payingBank), ComplianceMetadata{UCP600Check: true}); err != nil {
		return fmt.Errorf("ReleasePaymentForLC: failed to create payment audit log: %w", err)
	}
	event, _ := json.Marshal(map[string]interface{}{
		"lcID": lcID, "paymentID": paymentID, "amount": amountValue,
		"currency": currency, "paymentDate": paymentDate,
		"payingBank": payingBank, "status": "PAYMENT_RELEASED",
	})
	ctx.GetStub().SetEvent("LCPaymentReleased", event)
	return nil
}

// ResetLCStatusForTesting is retained for ABI compatibility but is disabled:
// arbitrary LC status writes bypass the guarded payment workflow.
func (c *CoffeeContract) ResetLCStatusForTesting(ctx contractapi.TransactionContextInterface,
	lcID string, targetStatus string) error {
	return fmt.Errorf("ResetLCStatusForTesting: disabled; use the guarded LC workflow transitions")
}

// LinkShipmentToLC binds one newly registered shipment to its allocated LC.
func (c *CoffeeContract) LinkShipmentToLC(ctx contractapi.TransactionContextInterface,
	lcID, shipmentID string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("LinkShipmentToLC: failed to get caller MSP ID: %w", err)
	}
	if actorMSP != "ECTAMSP" {
		return fmt.Errorf("LinkShipmentToLC: unauthorized - only ECTA exporters can link a shipment, got: %s", actorMSP)
	}
	if err := ValidateID(lcID, "lcID"); err != nil {
		return fmt.Errorf("LinkShipmentToLC: %w", err)
	}
	if err := ValidateID(shipmentID, "shipmentID"); err != nil {
		return fmt.Errorf("LinkShipmentToLC: %w", err)
	}

	// Read LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("failed to read LC: %v", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("failed to unmarshal LC: %v", err)
	}

	if lc.Status != "FOREX_ALLOCATED" {
		return fmt.Errorf("LinkShipmentToLC: LC must be FOREX_ALLOCATED before shipment linking, current: %s", lc.Status)
	}
	if lc.ShipmentID != "" && lc.ShipmentID != shipmentID {
		return fmt.Errorf("LinkShipmentToLC: LC %s is already linked to shipment %s", lcID, lc.ShipmentID)
	}
	shipment, err := c.ReadShipment(ctx, shipmentID)
	if err != nil {
		return fmt.Errorf("LinkShipmentToLC: failed to read shipment %s: %w", shipmentID, err)
	}
	if shipment.ContractID != lc.ContractID || shipment.ExporterID != lc.ExporterID {
		return fmt.Errorf("LinkShipmentToLC: shipment %s does not match LC %s contract/exporter", shipmentID, lcID)
	}

	// Get timestamp
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("failed to get tx timestamp: %v", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// The LC remains FOREX_ALLOCATED while the exporter prepares/delivers the shipment.
	lc.ShipmentID = shipmentID
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("failed to marshal LC: %v", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("failed to save LC: %v", err)
	}

	// Emit event
	event := map[string]interface{}{
		"eventType":  "LCShipmentCreated",
		"lcID":       lcID,
		"shipmentID": shipmentID,
		"timestamp":  txTime.Format(time.RFC3339),
	}
	eventJSON, _ := json.Marshal(event)
	ctx.GetStub().SetEvent("LCShipmentCreated", eventJSON)

	fmt.Printf("LinkShipmentToLC: LC %s linked to shipment %s, status remains %s\n", lcID, shipmentID, lc.Status)
	return nil
}

// SubmitLCDocuments is retained for ABI compatibility. LC-only document
// submission is disabled; submit through the delivered-shipment payment.
func (c *CoffeeContract) SubmitLCDocuments(ctx contractapi.TransactionContextInterface,
	lcID, documentIDsJSON string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("SubmitLCDocuments: failed to get caller MSP ID: %w", err)
	}
	if actorMSP != "ECTAMSP" {
		return fmt.Errorf("SubmitLCDocuments: unauthorized - only ECTAMSP exporters can submit shipment documents, got: %s", actorMSP)
	}
	return fmt.Errorf("SubmitLCDocuments: disabled; submit documents on the canonical delivered-shipment payment with SubmitPaymentDocuments")
}

// QueryLCsByContract - Get all LCs for a specific contract
func (c *CoffeeContract) QueryLCsByContract(ctx contractapi.TransactionContextInterface,
	contractID string) ([]*LetterOfCredit, error) {

	return c.queryLCs(ctx, fmt.Sprintf(`{"contractId":"%s"}`, contractID))
}

// ==================== LC DISCREPANCY HANDLING FUNCTIONS ====================
// UCP 600 Article 14: Bank has 5 banking days to examine documents
// Discrepancies are common: incorrect dates, missing signatures, description mismatches, etc.

// ReportLCDiscrepancy - Bank reports document discrepancy
// TRIGGER: During document examination, bank finds issues
func (c *CoffeeContract) ReportLCDiscrepancy(ctx contractapi.TransactionContextInterface,
	lcID, discrepancyID, discrepancyType, severity, document, issue, affectedClauses, recommendedAction string) error {

	fmt.Printf("=== ReportLCDiscrepancy called: lcID=%s, discrepancyID=%s ===\n", lcID, discrepancyID)

	// Get existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to read LC: %w", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("ReportLCDiscrepancy: LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to unmarshal LC: %w", err)
	}

	// Get caller identity
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to get client identity: %w", err)
	}
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to get MSP ID: %w", err)
	}

	// RBAC: Only banks can report discrepancies
	if !isBankMSP(mspID) {
		return fmt.Errorf("ReportLCDiscrepancy: unauthorized - only banks can report discrepancies (caller MSP: %s)", mspID)
	}
	if err := ValidateID(discrepancyID, "discrepancyID"); err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: %w", err)
	}
	if lc.Status != "ISSUED" && lc.Status != "FOREX_ALLOCATED" && lc.Status != "UTILIZED" && lc.Status != "AMENDED" {
		return fmt.Errorf("ReportLCDiscrepancy: documents can only be examined for active issued LCs, current status: %s", lc.Status)
	}
	discrepancyType = strings.TrimSpace(discrepancyType)
	severity = strings.ToUpper(strings.TrimSpace(severity))
	document = strings.TrimSpace(document)
	issue = strings.TrimSpace(issue)
	if discrepancyType == "" || document == "" || len(issue) < 10 || len(issue) > MaxStringLen {
		return fmt.Errorf("ReportLCDiscrepancy: type and document are required and issue must be between 10 and %d characters", MaxStringLen)
	}
	if severity != "MINOR" && severity != "MAJOR" && severity != "CRITICAL" {
		return fmt.Errorf("ReportLCDiscrepancy: severity must be MINOR, MAJOR, or CRITICAL")
	}
	for _, current := range lc.Discrepancies {
		if current.DiscrepancyID == discrepancyID {
			return fmt.Errorf("ReportLCDiscrepancy: discrepancy %s already exists", discrepancyID)
		}
	}
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to get transaction timestamp: %w", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Create new discrepancy
	discrepancy := LCDiscrepancy{
		DiscrepancyID:     discrepancyID,
		DiscrepancyType:   discrepancyType,
		Severity:          severity,
		Document:          document,
		Issue:             issue,
		AffectedClauses:   strings.TrimSpace(affectedClauses),
		RecommendedAction: strings.TrimSpace(recommendedAction),
		ReportedDate:      txTime,
		ReportedBy:        clientID,
		ReportedByMSP:     mspID,
		Status:            "OPEN",
	}

	// Add to LC discrepancies
	lc.Discrepancies = append(lc.Discrepancies, discrepancy)
	lc.DiscrepancyResolved = false

	// Update LC status to indicate issues
	if lc.NegotiationStatus != "UNDER_NEGOTIATION" {
		lc.NegotiationStatus = "UNDER_NEGOTIATION"
		lc.NegotiationDate = txTime.Format(time.RFC3339)
		lc.NegotiatingBank = mspID
	}

	lc.LastUpdatedBy = clientID
	lc.LastUpdatedByMSP = mspID
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to marshal: %w", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to update state: %w", err)
	}

	log.Printf("⚠ LC Discrepancy reported: %s - Document: %s - Issue: %s\n", lcID, document, issue)
	changes := []FieldChange{
		{FieldName: "discrepancyId", OldValue: "", NewValue: discrepancyID, DataType: "string"},
		{FieldName: "discrepancyType", OldValue: "", NewValue: discrepancyType, DataType: "string"},
		{FieldName: "severity", OldValue: "", NewValue: severity, DataType: "string"},
		{FieldName: "document", OldValue: "", NewValue: document, DataType: "string"},
		{FieldName: "issue", OldValue: "", NewValue: issue, DataType: "string"},
	}
	compliance := ComplianceMetadata{UCP600Check: true, ComplianceNote: "Bank reported an LC document discrepancy."}
	if err := c.CreateAuditLog(ctx, "REPORT_DISCREPANCY", "LC_DISCREPANCY", lcID+"::"+discrepancyID, "", "OPEN", changes, issue, compliance); err != nil {
		return fmt.Errorf("ReportLCDiscrepancy: failed to create audit log: %w", err)
	}

	return nil
}

// ResolveLCDiscrepancy - Exporter/Bank resolves discrepancy
// METHODS: Document correction, waiver request, LC amendment
func (c *CoffeeContract) ResolveLCDiscrepancy(ctx contractapi.TransactionContextInterface,
	lcID, discrepancyID, resolution string) error {

	fmt.Printf("=== ResolveLCDiscrepancy called: lcID=%s, discrepancyID=%s ===\n", lcID, discrepancyID)

	// Get existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to read LC: %w", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("ResolveLCDiscrepancy: LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to unmarshal LC: %w", err)
	}

	// Get caller identity
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to get client identity: %w", err)
	}
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to get MSP ID: %w", err)
	}
	if !isBankMSP(mspID) {
		return fmt.Errorf("ResolveLCDiscrepancy: unauthorized - only banks can resolve discrepancies (caller MSP: %s)", mspID)
	}
	resolution = strings.TrimSpace(resolution)
	if resolution == "" || len(resolution) > MaxStringLen {
		return fmt.Errorf("ResolveLCDiscrepancy: resolution is required and cannot exceed %d characters", MaxStringLen)
	}
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to get transaction timestamp: %w", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Find and update discrepancy
	discrepancyFound := false
	for i, disc := range lc.Discrepancies {
		if disc.DiscrepancyID == discrepancyID {
			if disc.Status != "OPEN" {
				return fmt.Errorf("ResolveLCDiscrepancy: discrepancy %s is not open", discrepancyID)
			}
			lc.Discrepancies[i].Status = "RESOLVED"
			lc.Discrepancies[i].Resolution = resolution
			lc.Discrepancies[i].ResolvedDate = txTime.Format(time.RFC3339)
			lc.Discrepancies[i].ResolvedBy = clientID
			lc.Discrepancies[i].ResolvedByMSP = mspID
			discrepancyFound = true
			break
		}
	}

	if !discrepancyFound {
		return fmt.Errorf("ResolveLCDiscrepancy: discrepancy %s not found in LC %s", discrepancyID, lcID)
	}

	// Check if all discrepancies are resolved
	allResolved := true
	for _, disc := range lc.Discrepancies {
		if disc.Status == "OPEN" {
			allResolved = false
			break
		}
	}

	if allResolved {
		lc.DiscrepancyResolved = true
		lc.NegotiationStatus = "ACCEPTED"
		log.Printf("✅ All LC discrepancies resolved: %s\n", lcID)
	}

	lc.LastUpdatedBy = clientID
	lc.LastUpdatedByMSP = mspID
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to marshal: %w", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to update state: %w", err)
	}

	fmt.Printf("✅ LC Discrepancy resolved: %s - %s\n", discrepancyID, resolution)
	changes := []FieldChange{
		{FieldName: "discrepancyStatus", OldValue: "OPEN", NewValue: "RESOLVED", DataType: "string"},
		{FieldName: "resolution", OldValue: "", NewValue: resolution, DataType: "string"},
	}
	if err := c.CreateAuditLog(ctx, "RESOLVE_DISCREPANCY", "LC_DISCREPANCY", lcID+"::"+discrepancyID, "OPEN", "RESOLVED", changes, resolution, ComplianceMetadata{UCP600Check: true, ComplianceNote: "Bank resolved an LC document discrepancy."}); err != nil {
		return fmt.Errorf("ResolveLCDiscrepancy: failed to create audit log: %w", err)
	}

	return nil
}

// WaiveLCDiscrepancy - Bank waives discrepancy (accepts documents despite issue)
// DECISION: Buyer/Bank decides to proceed despite minor discrepancy
func (c *CoffeeContract) WaiveLCDiscrepancy(ctx contractapi.TransactionContextInterface,
	lcID, discrepancyID, waiverReason string) error {

	fmt.Printf("=== WaiveLCDiscrepancy called: lcID=%s, discrepancyID=%s ===\n", lcID, discrepancyID)

	// Get existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to read LC: %w", err)
	}
	if lcJSON == nil {
		return fmt.Errorf("WaiveLCDiscrepancy: LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to unmarshal LC: %w", err)
	}

	// Get caller identity
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to get client identity: %w", err)
	}
	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to get MSP ID: %w", err)
	}
	if !isBankMSP(mspID) {
		return fmt.Errorf("WaiveLCDiscrepancy: unauthorized - only banks can waive discrepancies")
	}
	waiverReason = strings.TrimSpace(waiverReason)
	if waiverReason == "" || len(waiverReason) > MaxStringLen {
		return fmt.Errorf("WaiveLCDiscrepancy: waiver reason is required and cannot exceed %d characters", MaxStringLen)
	}
	txTimestamp, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to get transaction timestamp: %w", err)
	}
	txTime := time.Unix(txTimestamp.Seconds, int64(txTimestamp.Nanos)).UTC()

	// Find and waive discrepancy
	discrepancyFound := false
	for i, disc := range lc.Discrepancies {
		if disc.DiscrepancyID == discrepancyID {
			if disc.Status != "OPEN" {
				return fmt.Errorf("WaiveLCDiscrepancy: discrepancy %s is not open", discrepancyID)
			}
			lc.Discrepancies[i].Status = "WAIVED"
			lc.Discrepancies[i].Resolution = "WAIVED: " + waiverReason
			lc.Discrepancies[i].ResolvedDate = txTime.Format(time.RFC3339)
			lc.Discrepancies[i].ResolvedBy = clientID
			lc.Discrepancies[i].ResolvedByMSP = mspID
			discrepancyFound = true
			break
		}
	}

	if !discrepancyFound {
		return fmt.Errorf("WaiveLCDiscrepancy: discrepancy %s not found in LC %s", discrepancyID, lcID)
	}

	// Check if all discrepancies are resolved or waived
	allResolved := true
	for _, disc := range lc.Discrepancies {
		if disc.Status == "OPEN" {
			allResolved = false
			break
		}
	}

	if allResolved {
		lc.DiscrepancyResolved = true
		lc.NegotiationStatus = "ACCEPTED"
		log.Printf("✅ All LC discrepancies resolved/waived: %s\n", lcID)
	}

	lc.LastUpdatedBy = clientID
	lc.LastUpdatedByMSP = mspID
	lc.UpdatedAt = txTime

	lcJSON, err = json.Marshal(lc)
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to marshal: %w", err)
	}

	err = ctx.GetStub().PutState("LC_"+lcID, lcJSON)
	if err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to update state: %w", err)
	}

	fmt.Printf("✅ LC Discrepancy waived: %s - Reason: %s\n", discrepancyID, waiverReason)
	changes := []FieldChange{
		{FieldName: "discrepancyStatus", OldValue: "OPEN", NewValue: "WAIVED", DataType: "string"},
		{FieldName: "waiverReason", OldValue: "", NewValue: waiverReason, DataType: "string"},
	}
	if err := c.CreateAuditLog(ctx, "WAIVE_DISCREPANCY", "LC_DISCREPANCY", lcID+"::"+discrepancyID, "OPEN", "WAIVED", changes, waiverReason, ComplianceMetadata{UCP600Check: true, ComplianceNote: "Bank waived an LC document discrepancy."}); err != nil {
		return fmt.Errorf("WaiveLCDiscrepancy: failed to create audit log: %w", err)
	}

	return nil
}

// RejectLCDocuments is retained for ABI compatibility, but LC-only document
// rejection is disabled. Rejections belong to the submitted payment record.
func (c *CoffeeContract) RejectLCDocuments(ctx contractapi.TransactionContextInterface,
	lcID, rejectionReason string) error {
	actorMSP, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RejectLCDocuments: failed to get caller MSP ID: %w", err)
	}
	if !isBankMSP(actorMSP) {
		return fmt.Errorf("RejectLCDocuments: unauthorized - only banks can reject payment documents, got: %s", actorMSP)
	}
	return fmt.Errorf("RejectLCDocuments: disabled; reject the exporter's submitted payment documents with RejectPaymentDocuments")
}

// GetLCDiscrepancies - Query all discrepancies for an LC
func (c *CoffeeContract) GetLCDiscrepancies(ctx contractapi.TransactionContextInterface,
	lcID string) ([]LCDiscrepancy, error) {

	// Get existing LC
	lcJSON, err := ctx.GetStub().GetState("LC_" + lcID)
	if err != nil {
		return nil, fmt.Errorf("GetLCDiscrepancies: failed to read LC: %w", err)
	}
	if lcJSON == nil {
		return nil, fmt.Errorf("GetLCDiscrepancies: LC %s does not exist", lcID)
	}

	var lc LetterOfCredit
	err = json.Unmarshal(lcJSON, &lc)
	if err != nil {
		return nil, fmt.Errorf("GetLCDiscrepancies: failed to unmarshal LC: %w", err)
	}

	if lc.Discrepancies == nil {
		return []LCDiscrepancy{}, nil
	}
	return lc.Discrepancies, nil
}

// QueryLCsWithDiscrepancies - Get all LCs that have unresolved discrepancies
func (c *CoffeeContract) QueryLCsWithDiscrepancies(ctx contractapi.TransactionContextInterface) ([]*LetterOfCredit, error) {

	return c.queryLCs(ctx, `{"discrepancyResolved":false,"negotiationStatus":"UNDER_NEGOTIATION"}`)
}

// UpdateLC - Full LC update function (for forex allocation and complex updates)
// This function allows updating any LC fields including forex allocation data
func (c *CoffeeContract) UpdateLC(ctx contractapi.TransactionContextInterface, lcID string, lcDataJSON string) error {
	// Keep the transaction name for ABI compatibility. Replacing an entire
	// LC from caller-supplied JSON can alter its exporter, shipment, amount,
	// currency, allocation terms, and review history without the dedicated
	// lifecycle checks. Supported LC changes use dedicated transactions.
	return fmt.Errorf("UpdateLC: disabled; use the dedicated guarded LC lifecycle transactions")
}
