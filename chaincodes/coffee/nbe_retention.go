package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

// NBERetentionAccount — ledger anchor for exporter FCY retention accounts (NBE policy).
type NBERetentionAccount struct {
	AccountRef            string    `json:"accountRef"`
	ExporterID            string    `json:"exporterId"`
	AccountNumber         string    `json:"accountNumber"`
	AccountType           string    `json:"accountType"`
	Currency              string    `json:"currency"`
	RetentionPercentage   float64   `json:"retentionPercentage"`
	MinimumBalance        float64   `json:"minimumBalance"`
	HoldsPolicy           string    `json:"holdsPolicy"`
	Status                string    `json:"status"`
	RecordedBy            string    `json:"recordedBy"`
	RecordedByMSP         string    `json:"recordedByMsp"`
	UpdatedAt             time.Time `json:"updatedAt"`
	CreatedAt             time.Time `json:"createdAt"`
}

type NBERetentionPenalty struct {
	PenaltyRef     string    `json:"penaltyRef"`
	AccountRef     string    `json:"accountRef"`
	ExporterID     string    `json:"exporterId"`
	ViolationType  string    `json:"violationType"`
	PenaltyAmount  float64   `json:"penaltyAmount"`
	Currency       string    `json:"currency"`
	RecordedBy     string    `json:"recordedBy"`
	RecordedByMSP  string    `json:"recordedByMsp"`
	CalculatedAt   time.Time `json:"calculatedAt"`
}

type NBERetentionWaiverRequest struct {
	WaiverRef      string    `json:"waiverRef"`
	RequestType    string    `json:"requestType"`
	ExporterID     string    `json:"exporterId"`
	AccountRef     string    `json:"accountRef"`
	PenaltyRef     string    `json:"penaltyRef"`
	Justification  string    `json:"justification"`
	RequestedBy    string    `json:"requestedBy"`
	RequestedByMSP string    `json:"requestedByMsp"`
	RequestStatus  string    `json:"requestStatus"`
	RequestedAt    time.Time `json:"requestedAt"`
}

func retentionAccountKey(accountRef string) string {
	return "NBERETACC_" + accountRef
}

func retentionPenaltyKey(penaltyRef string) string {
	return "NBERETPEN_" + penaltyRef
}

func retentionWaiverKey(waiverRef string) string {
	return "NBERETWAIVER_" + waiverRef
}

// RecordRetentionAccount — NBE registers or updates an exporter retention account on the ledger.
func (c *CoffeeContract) RecordRetentionAccount(ctx contractapi.TransactionContextInterface,
	accountRef, exporterID, accountNumber, accountType, currency, retentionPctStr,
	minimumBalanceStr, holdsPolicy, status, recordedBy, recordedAtRFC3339 string) error {

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: failed to get MSP ID: %w", err)
	}
	if mspID != "NBEMSP" {
		return fmt.Errorf("RecordRetentionAccount: unauthorized — only NBEMSP (got %s)", mspID)
	}
	if err := ValidateID(accountRef, "accountRef"); err != nil {
		return err
	}
	if strings.TrimSpace(exporterID) == "" || strings.TrimSpace(accountNumber) == "" {
		return fmt.Errorf("RecordRetentionAccount: exporterID and accountNumber are required")
	}
	retentionPct, err := parseNonNegativeFloat(retentionPctStr, "retentionPct")
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: %w", err)
	}
	if retentionPct > 100 {
		return fmt.Errorf("RecordRetentionAccount: retention percentage cannot exceed 100")
	}
	minBalance, err := parseNonNegativeFloat(minimumBalanceStr, "minimumBalance")
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: %w", err)
	}
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: failed to get client identity: %w", err)
	}
	now, err := timeFromRFC3339OrStub(recordedAtRFC3339, ctx)
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: %w", err)
	}

	key := retentionAccountKey(accountRef)
	existingJSON, _ := ctx.GetStub().GetState(key)
	createdAt := now
	if existingJSON != nil {
		var prior NBERetentionAccount
		if err := json.Unmarshal(existingJSON, &prior); err == nil {
			createdAt = prior.CreatedAt
		}
	}
	doc := NBERetentionAccount{
		AccountRef:          accountRef,
		ExporterID:          exporterID,
		AccountNumber:       accountNumber,
		AccountType:         defaultString(accountType, "FOREX_RETENTION"),
		Currency:            currency,
		RetentionPercentage: retentionPct,
		MinimumBalance:      minBalance,
		HoldsPolicy:         defaultString(holdsPolicy, "STANDARD"),
		Status:              defaultString(status, "ACTIVE"),
		RecordedBy:          defaultString(recordedBy, clientID),
		RecordedByMSP:       mspID,
		UpdatedAt:           now,
		CreatedAt:           createdAt,
	}
	payload, err := json.Marshal(doc)
	if err != nil {
		return fmt.Errorf("RecordRetentionAccount: marshal: %w", err)
	}
	if err := ctx.GetStub().PutState(key, payload); err != nil {
		return fmt.Errorf("RecordRetentionAccount: PutState: %w", err)
	}
	return c.CreateAuditLog(ctx, "RECORD_RETENTION_ACCOUNT", "NBE_RETENTION_ACCOUNT", accountRef, "", doc.Status, nil,
		"NBE retention account", ComplianceMetadata{NBECompliance: true})
}

// RecordRetentionPenalty — NBE records a retention-policy penalty on the ledger.
func (c *CoffeeContract) RecordRetentionPenalty(ctx contractapi.TransactionContextInterface,
	penaltyRef, accountRef, exporterID, violationType, penaltyAmountStr, currency,
	recordedBy, calculatedAtRFC3339 string) error {

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RecordRetentionPenalty: failed to get MSP ID: %w", err)
	}
	if mspID != "NBEMSP" {
		return fmt.Errorf("RecordRetentionPenalty: unauthorized — only NBEMSP (got %s)", mspID)
	}
	if err := ValidateID(penaltyRef, "penaltyRef"); err != nil {
		return err
	}
	amount, err := parsePositiveFloat(penaltyAmountStr, "penaltyAmount")
	if err != nil {
		return fmt.Errorf("RecordRetentionPenalty: %w", err)
	}
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("RecordRetentionPenalty: failed to get client identity: %w", err)
	}
	calculatedAt, err := timeFromRFC3339OrStub(calculatedAtRFC3339, ctx)
	if err != nil {
		return fmt.Errorf("RecordRetentionPenalty: %w", err)
	}

	doc := NBERetentionPenalty{
		PenaltyRef:    penaltyRef,
		AccountRef:    accountRef,
		ExporterID:    exporterID,
		ViolationType: violationType,
		PenaltyAmount: amount,
		Currency:      currency,
		RecordedBy:    defaultString(recordedBy, clientID),
		RecordedByMSP: mspID,
		CalculatedAt:  calculatedAt,
	}
	payload, err := json.Marshal(doc)
	if err != nil {
		return fmt.Errorf("RecordRetentionPenalty: marshal: %w", err)
	}
	key := retentionPenaltyKey(penaltyRef)
	if err := ctx.GetStub().PutState(key, payload); err != nil {
		return fmt.Errorf("RecordRetentionPenalty: PutState: %w", err)
	}
	return c.CreateAuditLog(ctx, "RECORD_RETENTION_PENALTY", "NBE_RETENTION_PENALTY", penaltyRef, "", "CALCULATED", nil,
		violationType, ComplianceMetadata{NBECompliance: true})
}

// RecordRetentionWaiverRequest — exporter/NBE workflow anchor for retention waivers.
func (c *CoffeeContract) RecordRetentionWaiverRequest(ctx contractapi.TransactionContextInterface,
	waiverRef, requestType, exporterID, accountRef, penaltyRef, justification,
	requestedBy, requestedAtRFC3339 string) error {

	mspID, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return fmt.Errorf("RecordRetentionWaiverRequest: failed to get MSP ID: %w", err)
	}
	// Exporters submit; NBE may also file on behalf during testing.
	if mspID != "NBEMSP" && mspID != "ECTAMSP" {
		return fmt.Errorf("RecordRetentionWaiverRequest: unauthorized MSP %s", mspID)
	}
	if err := ValidateID(waiverRef, "waiverRef"); err != nil {
		return err
	}
	if strings.TrimSpace(justification) == "" {
		return fmt.Errorf("RecordRetentionWaiverRequest: justification is required")
	}
	clientID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return fmt.Errorf("RecordRetentionWaiverRequest: failed to get client identity: %w", err)
	}
	requestedAt, err := timeFromRFC3339OrStub(requestedAtRFC3339, ctx)
	if err != nil {
		return fmt.Errorf("RecordRetentionWaiverRequest: %w", err)
	}

	doc := NBERetentionWaiverRequest{
		WaiverRef:      waiverRef,
		RequestType:    requestType,
		ExporterID:     exporterID,
		AccountRef:     accountRef,
		PenaltyRef:     penaltyRef,
		Justification:  justification,
		RequestedBy:    defaultString(requestedBy, clientID),
		RequestedByMSP: mspID,
		RequestStatus:  "PENDING",
		RequestedAt:    requestedAt,
	}
	payload, err := json.Marshal(doc)
	if err != nil {
		return fmt.Errorf("RecordRetentionWaiverRequest: marshal: %w", err)
	}
	key := retentionWaiverKey(waiverRef)
	if err := ctx.GetStub().PutState(key, payload); err != nil {
		return fmt.Errorf("RecordRetentionWaiverRequest: PutState: %w", err)
	}
	return c.CreateAuditLog(ctx, "RECORD_RETENTION_WAIVER", "NBE_RETENTION_WAIVER", waiverRef, "", "PENDING", nil,
		requestType, ComplianceMetadata{NBECompliance: true})
}

func parsePositiveFloat(raw, field string) (float64, error) {
	return parseBoundedFloat(raw, field, true, false)
}

func parseNonNegativeFloat(raw, field string) (float64, error) {
	return parseBoundedFloat(raw, field, false, false)
}

func parseBoundedFloat(raw, field string, positive, allowEmpty bool) (float64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		if allowEmpty {
			return 0, nil
		}
		return 0, fmt.Errorf("%s is required", field)
	}
	val, err := strconvParseFloat(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid %s: %w", field, err)
	}
	if positive && val <= 0 {
		return 0, fmt.Errorf("%s must be positive", field)
	}
	if !positive && val < 0 {
		return 0, fmt.Errorf("%s cannot be negative", field)
	}
	return val, nil
}

func strconvParseFloat(raw string) (float64, error) {
	return strconv.ParseFloat(raw, 64)
}

func defaultString(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return value
}

func timeFromRFC3339OrStub(rfc string, ctx contractapi.TransactionContextInterface) (time.Time, error) {
	rfc = strings.TrimSpace(rfc)
	if rfc != "" {
		return time.Parse(time.RFC3339, rfc)
	}
	ts, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return time.Time{}, err
	}
	return ts.AsTime(), nil
}