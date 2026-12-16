package main

// Banks workflow fix round, chaincode (2026-11-16, coffee v2.3 seq 21):
// F-A  CreateShipment range scan returned an error on the FIRST
//      contract-matching LC whose status was not FOREX_ALLOCATED /
//      UTILIZED / PAYMENT_RELEASED, instead of continuing the scan.
//      At contract approval the ECTA handoff creates a REQUESTED LC
//      with id LC-<contractID> that stays REQUESTED forever, so any
//      real LC whose ID sorts after LC-CONT-... (lcID starting D-Z)
//      could never create a shipment. The fix continues past a
//      non-qualifying LC and still refuses when NO qualifying LC
//      exists.
// F-AM SettlePayment auto-map looked the forex allocation up as
//      GetState("FOREX_" + lcID), but the stored key is the
//      double-prefixed FOREX_FOREX_<lcID>_REQUEST (AllocateForex is
//      invoked with forexID "FOREX_<lcID>_REQUEST" and every forex
//      read prefixes "FOREX_"). The zero-rate fallback was dead; the
//      fix reads the key that actually exists.
// F-D  The legacy SubmitLCDocuments entrypoint is disabled. The canonical
//      workflow stores exporter document IDs on the shipment payment, then
//      lets the bank review that payment and advance the linked LC atomically.
//
// All tests run the real chaincode functions through the real
// contractapi chaincode on a MockStub (same harness as
// response_schema_test.go / leg2_fixes_test.go).

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/hyperledger/fabric-chaincode-go/shimtest"
)

// invokeMsg is invoke() plus the error message: contractapi puts a
// failed call's error text in res.Message, not in the payload.
func invokeMsg(t *testing.T, stub *shimtest.MockStub, fn string, args ...string) (int32, string, string) {
	t.Helper()
	argv := [][]byte{[]byte(fn)}
	for _, a := range args {
		argv = append(argv, []byte(a))
	}
	res := stub.MockInvoke("tx-"+fn, argv)
	return res.Status, string(res.Payload), res.Message
}

const faContractJSON = `{
	"contractId": "CONT-VERIFY-FA-1", "exporterId": "EXP-FA-1",
	"buyerId": "BUYER-FA-1", "buyerName": "Buyer FA",
	"buyerCountry": "DE", "quantity": 1000, "pricePerKg": 50,
	"totalValue": 50000, "currency": "USD", "paymentMethod": "LC",
	"eudrRequired": false
}`

// faLCJSON builds a minimal LC doc for the F-A scan tests.
func faLCJSON(lcID, status string) string {
	b, _ := json.Marshal(map[string]interface{}{
		"lcId": lcID, "contractId": "CONT-VERIFY-FA-1",
		"exporterId": "EXP-FA-1", "issuingBank": "CBE",
		"advisingBank": "CBE", "beneficiary": "Exporter FA",
		"amount": 50000, "currency": "USD", "status": status,
		"expiryDate":  "2027-01-01",
		"requestDate": "2026-11-16T00:00:00Z",
		"terms":       "UCP600", "documents": []string{},
		"amendments": []string{}, "amendmentCount": 0,
		"discrepancies": []string{}, "discrepancyResolved": true,
		"negotiationStatus": "NOT_STARTED",
	})
	return string(b)
}

// TestCreateShipmentSkipsPhantomLC (F-A): the REQUESTED handoff record
// LC-CONT-VERIFY-FA-1 sorts BEFORE the real LC LC-VERIFY-FA-1
// ('C' < 'V'), so on the old code the scan hit the phantom first and
// returned "current LC status: REQUESTED". The shipment must now
// create, validated against the real FOREX_ALLOCATED LC.
func TestCreateShipmentSkipsPhantomLC(t *testing.T) {
	stub := newTestStub(t)
	// CreateShipment writes an audit log at the end (CaptureIdentity
	// needs a creator, else GetMSPID nil-panics on the MockStub).
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "CONTRACT_CONT-VERIFY-FA-1", faContractJSON)
	// Phantom first in range order (LC_LC-CONT-... < LC_LC-VERIFY-...).
	seedState(t, stub, "LC_LC-CONT-VERIFY-FA-1", faLCJSON("LC-CONT-VERIFY-FA-1", "REQUESTED"))
	seedState(t, stub, "LC_LC-VERIFY-FA-1", faLCJSON("LC-VERIFY-FA-1", "FOREX_ALLOCATED"))

	status, payload := invoke(t, stub, "CreateShipment",
		"SHIP-VERIFY-FA-1", "CONT-VERIFY-FA-1", "EXP-FA-1", "BUYER-FA-1",
		"Ethiopia", "0", "Grade 1", "ICO-FA-1", "", "SEA", "0", "0", "AUTO", "[]")
	if status != 200 {
		t.Fatalf("CreateShipment with phantom + allocated LC: status %d, payload %s (want 200)", status, payload)
	}

	status, payload = invoke(t, stub, "ReadShipment", "SHIP-VERIFY-FA-1")
	if status != 200 {
		t.Fatalf("ReadShipment: status %d, payload %s", status, payload)
	}
	if !strings.Contains(payload, `"status":"CREATED"`) {
		t.Fatalf("shipment not CREATED: %s", payload)
	}
	// The phantom record itself must be untouched.
	status, payload = invoke(t, stub, "ReadLC", "LC-CONT-VERIFY-FA-1")
	if status != 200 || !strings.Contains(payload, `"status":"REQUESTED"`) {
		t.Fatalf("phantom LC changed: status %d, payload %s", status, payload)
	}
}

// TestCreateShipmentOnlyPhantomLCRefuses (F-A guard): a contract whose
// ONLY LC is the REQUESTED handoff record must still be refused —
// a shipment with no allocated LC must not be created.
func TestCreateShipmentOnlyPhantomLCRefuses(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "CONTRACT_CONT-VERIFY-FA-1", faContractJSON)
	seedState(t, stub, "LC_LC-CONT-VERIFY-FA-1", faLCJSON("LC-CONT-VERIFY-FA-1", "REQUESTED"))

	status, _, message := invokeMsg(t, stub, "CreateShipment",
		"SHIP-VERIFY-FA-2", "CONT-VERIFY-FA-1", "EXP-FA-1", "BUYER-FA-1",
		"Ethiopia", "0", "Grade 1", "ICO-FA-1", "", "SEA", "0", "0", "AUTO", "[]")
	if status == 200 {
		t.Fatalf("CreateShipment with only a REQUESTED LC succeeded (want refusal)")
	}
	if !strings.Contains(message, "LC validation failed") {
		t.Fatalf("refusal message is not the LC-validation refusal: %s", message)
	}
}

func TestIssueLCRequiresDifferentApproverIdentity(t *testing.T) {
	stub := newTestStub(t)
	lcID := "LC-VERIFY-SEPARATE-APPROVAL"
	seedState(t, stub, "LC_"+lcID, faLCJSON(lcID, "REQUESTED"))

	setTestCreator(t, stub, "BanksMSP", "checker@banks.cecbs.et")
	status, _, message := invokeMsg(t, stub, "ApproveLC", lcID, "CBE", "CBE", "Exporter FA")
	if status != 200 {
		t.Fatalf("ApproveLC: status %d, message %s", status, message)
	}

	status, _, message = invokeMsg(t, stub, "IssueLC", lcID, "UCP600")
	if status == 200 || !strings.Contains(message, "different Fabric identities") {
		t.Fatalf("IssueLC by the same identity: status %d, message %s", status, message)
	}

	setTestCreator(t, stub, "BanksMSP", "approver@banks.cecbs.et")
	status, _, message = invokeMsg(t, stub, "IssueLC", lcID, "UCP600")
	if status != 200 {
		t.Fatalf("IssueLC by a different identity: status %d, message %s", status, message)
	}
}

func TestIssueLCRequiresRecordedApproverIdentity(t *testing.T) {
	stub := newTestStub(t)
	lcID := "LC-VERIFY-MISSING-APPROVER"
	seedState(t, stub, "LC_"+lcID, faLCJSON(lcID, "APPROVED"))
	setTestCreator(t, stub, "BanksMSP", "approver@banks.cecbs.et")

	status, _, message := invokeMsg(t, stub, "IssueLC", lcID, "UCP600")
	if status == 200 || !strings.Contains(message, "no recorded approver identity") {
		t.Fatalf("IssueLC without an approver identity: status %d, message %s", status, message)
	}
}

func TestCreateAndIssueLCIsDisabled(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	lcID := "LC-VERIFY-DISABLED-DIRECT"

	status, _, message := invokeMsg(t, stub, "CreateAndIssueLC",
		lcID, "CONT-1", "EXP-1", "CBE", "CBE", "Exporter", "Buyer",
		"10000", "USD", "2027-01-01", "2026-12-01", "Addis", "Djibouti",
		"Sight", "false", "false")
	if status == 200 || !strings.Contains(message, "is disabled") {
		t.Fatalf("CreateAndIssueLC should be disabled: status %d, message %s", status, message)
	}

	status, payload := invoke(t, stub, "ReadLC", lcID)
	if status == 200 {
		t.Fatalf("disabled CreateAndIssueLC wrote an LC: %s", payload)
	}
}

func TestAmendedLCRequiresCheckerThenDifferentIssuer(t *testing.T) {
	stub := newTestStub(t)
	lcID := "LC-VERIFY-AMEND-CHECKER"
	seedState(t, stub, "LC_"+lcID, faLCJSON(lcID, "ISSUED"))

	setTestCreator(t, stub, "BanksMSP", "maker@banks.cecbs.et")
	status, _, message := invokeMsg(t, stub, "AmendLC",
		lcID, "Update expiry", "", "2027-12-31", "", "maker")
	if status != 200 {
		t.Fatalf("AmendLC: status %d, message %s", status, message)
	}

	status, _, message = invokeMsg(t, stub, "UpdateLCStatus", lcID, "ISSUED")
	if status == 200 || !strings.Contains(message, "checker approval") {
		t.Fatalf("direct amended re-issue should fail: status %d, message %s", status, message)
	}

	status, _, message = invokeMsg(t, stub, "ApproveLC", lcID, "CBE", "CBE", "Exporter FA")
	if status == 200 || !strings.Contains(message, "maker and checker must be different") {
		t.Fatalf("amendment maker approved own amendment: status %d, message %s", status, message)
	}

	setTestCreator(t, stub, "BanksMSP", "checker@banks.cecbs.et")
	status, _, message = invokeMsg(t, stub, "ApproveLC", lcID, "CBE", "CBE", "Exporter FA")
	if status != 200 {
		t.Fatalf("checker approval of amendment: status %d, message %s", status, message)
	}

	status, _, message = invokeMsg(t, stub, "IssueLC", lcID, "UCP600")
	if status == 200 || !strings.Contains(message, "different Fabric identities") {
		t.Fatalf("amendment checker issued the LC: status %d, message %s", status, message)
	}

	setTestCreator(t, stub, "BanksMSP", "issuer@banks.cecbs.et")
	status, _, message = invokeMsg(t, stub, "IssueLC", lcID, "UCP600")
	if status != 200 {
		t.Fatalf("distinct approver issued amended LC: status %d, message %s", status, message)
	}
}

func TestStandbyLCRequiresMakerCheckerAndIssuer(t *testing.T) {
	stub := newTestStub(t)
	contract := SalesContract{
		ContractID:     "CONT-SBLC-VERIFY-1",
		ExporterID:     "EXP-SBLC-VERIFY-1",
		BuyerBank:      "Issuing Bank",
		ExporterBank:   "Advising Bank",
		ContractStatus: "APPROVED",
	}
	contractJSON, err := json.Marshal(contract)
	if err != nil {
		t.Fatal(err)
	}
	seedState(t, stub, "CONTRACT_"+contract.ContractID, string(contractJSON))

	setTestCreator(t, stub, "BanksMSP", "maker@banks.cecbs.et")
	args := []string{
		"SBLC-VERIFY-1", "SBLC-NUM-VERIFY-1", contract.ContractID, "1000",
		"USD", "2027-12-31", "PERFORMANCE", "Performance guarantee",
		"Beneficiary", "Applicant", "Demand terms", "", "",
	}
	status, _, message := invokeMsg(t, stub, "RequestStandbyLC", args...)
	if status != 200 {
		t.Fatalf("RequestStandbyLC: status %d, message %s", status, message)
	}
	duplicateArgs := append([]string(nil), args...)
	duplicateArgs[0] = "SBLC-VERIFY-2"
	status, _, message = invokeMsg(t, stub, "RequestStandbyLC", duplicateArgs...)
	if status == 200 || !strings.Contains(message, "standby LC number") {
		t.Fatalf("duplicate standby LC number should fail: status %d, message %s", status, message)
	}

	status, _, message = invokeMsg(t, stub, "ApproveStandbyLC", "SBLC-VERIFY-1")
	if status == 200 || !strings.Contains(message, "maker and checker must be different") {
		t.Fatalf("maker approved own standby LC: status %d, message %s", status, message)
	}
	status, _, message = invokeMsg(t, stub, "FinalizeStandbyLC", "SBLC-VERIFY-1")
	if status == 200 || !strings.Contains(message, "must be APPROVED") {
		t.Fatalf("unapproved standby LC was issued: status %d, message %s", status, message)
	}

	setTestCreator(t, stub, "BanksMSP", "checker@banks.cecbs.et")
	status, _, message = invokeMsg(t, stub, "ApproveStandbyLC", "SBLC-VERIFY-1")
	if status != 200 {
		t.Fatalf("ApproveStandbyLC: status %d, message %s", status, message)
	}
	status, _, message = invokeMsg(t, stub, "FinalizeStandbyLC", "SBLC-VERIFY-1")
	if status == 200 || !strings.Contains(message, "checker and issuer must be different") {
		t.Fatalf("checker issued standby LC: status %d, message %s", status, message)
	}

	setTestCreator(t, stub, "BanksMSP", "issuer@banks.cecbs.et")
	status, _, message = invokeMsg(t, stub, "FinalizeStandbyLC", "SBLC-VERIFY-1")
	if status != 200 {
		t.Fatalf("FinalizeStandbyLC with distinct issuer: status %d, message %s", status, message)
	}
	status, payload := invoke(t, stub, "GetStandbyLC", "SBLC-VERIFY-1")
	if status != 200 || !strings.Contains(payload, `"status":"ISSUED"`) {
		t.Fatalf("final standby LC state: status %d, payload %s", status, payload)
	}
}

func TestLegacyIssueStandbyLCIsDisabled(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP", "issuer@banks.cecbs.et")
	status, _, message := invokeMsg(t, stub, "IssueStandbyLC",
		"SBLC-LEGACY-1", "SBLC-NUM-LEGACY-1", "CONT-1", "1000",
		"USD", "2027-12-31", "PERFORMANCE", "purpose", "beneficiary",
		"applicant", "terms", "", "")
	if status == 200 || !strings.Contains(message, "is disabled") {
		t.Fatalf("legacy one-step IssueStandbyLC should fail: status %d, message %s", status, message)
	}
}

// faForexJSON is an ALLOCATED allocation stored at the real ledger key
// FOREX_FOREX_<lcID>_REQUEST, with fixed legacy test-fixture rates (57.25/40).
const faForexJSON = `{
	"forexId": "FOREX_LC-VERIFY-FA-1_REQUEST", "contractId": "CONT-VERIFY-FA-1",
	"exporterId": "EXP-FA-1", "lcId": "LC-VERIFY-FA-1",
	"requestedAmount": 50000, "allocatedAmount": 50000, "currency": "USD",
	"exchangeRate": 57.25, "officialRate": 57.25, "marketRate": 57.25,
	"retentionRate": 40, "retentionPercentage": 40,
	"retentionAmountUsd": 20000, "status": "ALLOCATED",
	"nbeApprovalRef": "NBE-FA-1", "exchangeRateId": "RATE-FA-1", "retentionPolicyId": "POLICY-FA-1",
	"requestDate": "2026-11-16T00:00:00Z",
	"screenedAgainst": []
}`

const faRateSnapshotJSON = `{"rateId":"RATE-FA-1","currency":"USD","midRate":57.25,"status":"ACTIVE"}`
const faPolicySnapshotJSON = `{"policyId":"POLICY-FA-1","commodityType":"COFFEE","retentionRate":40,"status":"ACTIVE"}`

// faPaymentJSON builds a VERIFIED bridge payment for the settle tests.
func faPaymentJSON(paymentID, lcID string) string {
	b, _ := json.Marshal(map[string]interface{}{
		"paymentId": paymentID, "contractId": "CONT-VERIFY-FA-1",
		"exporterId": "EXP-FA-1", "lcId": lcID,
		"shipmentId": "SHIP-FA-1", "releasedAt": "2020-01-01T00:00:00Z",
		"amount": 10000, "currency": "USD", "status": "VERIFIED",
		"paymentMethod": "LC",
	})
	return string(b)
}

func faReleasedLCJSON(lcID string) string {
	b, _ := json.Marshal(map[string]interface{}{
		"lcId": lcID, "contractId": "CONT-VERIFY-FA-1",
		"exporterId": "EXP-FA-1", "amount": 50000, "currency": "USD",
		"status": "PAYMENT_RELEASED", "shipmentId": "SHIP-FA-1",
	})
	return string(b)
}

const faDeliveredShipmentJSON = `{
	"shipmentId": "SHIP-FA-1", "contractId": "CONT-VERIFY-FA-1",
	"exporterId": "EXP-FA-1", "status": "DELIVERED", "valueUsd": 10000
}`

func faSettledMT103JSON(paymentID, lcID string) string {
	return faMT103JSON("MT103-FA-1", paymentID, lcID, SWIFT_STATUS_SETTLED)
}

func faMT103JSON(messageID, paymentID, lcID, status string) string {
	b, _ := json.Marshal(map[string]interface{}{
		"messageId": messageID, "messageType": MT103_SINGLE_CUSTOMER_CREDIT,
		"swiftReference": "SWIFTFA1", "amount": 10000, "currency": "USD",
		"status": status, "linkedPaymentId": paymentID, "linkedLcId": lcID,
		"createdAt": "2020-01-02T00:00:00Z",
	})
	return string(b)
}

// SettlePayment uses the allocation's NBE rate and policy snapshot, and must
// refuse to record settlement until the exact released shipment payment has
// a matching linked MT103 in SETTLED state.
func TestSettlePaymentRequiresSettledMT103AndUtilizesForex(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "PAYMENT_PAY-SHIP-FA-1", faPaymentJSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))
	seedState(t, stub, "FOREX_FOREX_LC-VERIFY-FA-1_REQUEST", faForexJSON)
	seedState(t, stub, "RATE_RATE-FA-1", faRateSnapshotJSON)
	seedState(t, stub, "POLICY_POLICY-FA-1", faPolicySnapshotJSON)
	seedState(t, stub, "LC_LC-VERIFY-FA-1", faReleasedLCJSON("LC-VERIFY-FA-1"))
	seedState(t, stub, "SHIPMENT_SHIP-FA-1", faDeliveredShipmentJSON)
	seedState(t, stub, "SWIFT_MT103-FA-1", faSettledMT103JSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))

	status, payload, message := invokeMsg(t, stub, "SettlePayment",
		"PAY-SHIP-FA-1", "0", "0", "Deutsche Bank", "DEUTDEFF", "SWIFTFA1", "NBE-FA-1")
	if status != 200 {
		t.Fatalf("SettlePayment with the matching settled MT103: status %d, payload %s, message %s", status, payload, message)
	}

	status, payload = invoke(t, stub, "ReadPayment", "PAY-SHIP-FA-1")
	if status != 200 {
		t.Fatalf("ReadPayment: status %d, payload %s", status, payload)
	}
	if !strings.Contains(payload, `"status":"SETTLED"`) {
		t.Fatalf("payment not SETTLED: %s", payload)
	}
	if !strings.Contains(payload, `"exchangeRate":57.25`) {
		t.Fatalf("exchange rate was not auto-mapped to 57.25: %s", payload)
	}
	if !strings.Contains(payload, `"retentionRate":40`) {
		t.Fatalf("retention rate was not auto-mapped to 40: %s", payload)
	}

	status, payload = invoke(t, stub, "ReadLC", "LC-VERIFY-FA-1")
	if status != 200 || !strings.Contains(payload, `"status":"SETTLED"`) {
		t.Fatalf("LC cascade to SETTLED did not happen: status %d, payload %s", status, payload)
	}

	status, payload = invoke(t, stub, "ReadForex", "FOREX_LC-VERIFY-FA-1_REQUEST")
	if status != 200 || !strings.Contains(payload, `"status":"UTILIZED"`) || !strings.Contains(payload, `"utilizedAmount":10000`) {
		t.Fatalf("forex utilization was not recorded with settlement: status %d, payload %s", status, payload)
	}
}

// An otherwise valid LC settlement still refuses if the allocated forex
// record is absent.
func TestSettlePaymentWithoutForexAllocationRefuses(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "PAYMENT_PAY-SHIP-FA-1", faPaymentJSON("PAY-SHIP-FA-1", "LC-NOFOREX-1"))
	seedState(t, stub, "LC_LC-NOFOREX-1", faReleasedLCJSON("LC-NOFOREX-1"))
	seedState(t, stub, "SHIPMENT_SHIP-FA-1", faDeliveredShipmentJSON)
	seedState(t, stub, "SWIFT_MT103-FA-2", faSettledMT103JSON("PAY-SHIP-FA-1", "LC-NOFOREX-1"))

	status, payload, message := invokeMsg(t, stub, "SettlePayment",
		"PAY-SHIP-FA-1", "0", "0", "Deutsche Bank", "DEUTDEFF", "SWIFTFA1", "NBE-FA-2")
	if status == 200 {
		t.Fatalf("SettlePayment with zero rates and no forex allocation succeeded (want refusal)")
	}
	if !strings.Contains(message, "no allocated NBE forex record") {
		t.Fatalf("refusal message is not the missing-allocation refusal: %s", message)
	}
	// And the payment must be untouched (still VERIFIED).
	status, payload = invoke(t, stub, "ReadPayment", "PAY-SHIP-FA-1")
	if status != 200 || !strings.Contains(payload, `"status":"VERIFIED"`) {
		t.Fatalf("refused payment changed state: status %d, payload %s", status, payload)
	}
}

func TestSettlePaymentRejectsMultipleActiveMT103s(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "PAYMENT_PAY-SHIP-FA-1", faPaymentJSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))
	seedState(t, stub, "FOREX_FOREX_LC-VERIFY-FA-1_REQUEST", faForexJSON)
	seedState(t, stub, "RATE_RATE-FA-1", faRateSnapshotJSON)
	seedState(t, stub, "POLICY_POLICY-FA-1", faPolicySnapshotJSON)
	seedState(t, stub, "LC_LC-VERIFY-FA-1", faReleasedLCJSON("LC-VERIFY-FA-1"))
	seedState(t, stub, "SHIPMENT_SHIP-FA-1", faDeliveredShipmentJSON)
	seedState(t, stub, "SWIFT_MT103-FA-1", faSettledMT103JSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))
	seedState(t, stub, "SWIFT_MT103-FA-2", faMT103JSON("MT103-FA-2", "PAY-SHIP-FA-1", "LC-VERIFY-FA-1", SWIFT_STATUS_PROCESSING))

	status, _, message := invokeMsg(t, stub, "SettlePayment",
		"PAY-SHIP-FA-1", "0", "0", "Deutsche Bank", "DEUTDEFF", "SWIFTFA1", "NBE-FA-1")
	if status == 200 || !strings.Contains(message, "exactly one active linked MT103") {
		t.Fatalf("SettlePayment should reject duplicate active MT103s: status %d, message %s", status, message)
	}
	status, payload := invoke(t, stub, "ReadPayment", "PAY-SHIP-FA-1")
	if status != 200 || !strings.Contains(payload, `"status":"VERIFIED"`) {
		t.Fatalf("ambiguous SWIFT records changed payment state: status %d, payload %s", status, payload)
	}
}

func TestSettlePaymentRequiresNBERateAndPolicySnapshots(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	legacyForex := strings.Replace(faForexJSON, `"exchangeRateId": "RATE-FA-1", "retentionPolicyId": "POLICY-FA-1",`, "", 1)
	seedState(t, stub, "PAYMENT_PAY-SHIP-FA-1", faPaymentJSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))
	seedState(t, stub, "FOREX_FOREX_LC-VERIFY-FA-1_REQUEST", legacyForex)
	seedState(t, stub, "LC_LC-VERIFY-FA-1", faReleasedLCJSON("LC-VERIFY-FA-1"))
	seedState(t, stub, "SHIPMENT_SHIP-FA-1", faDeliveredShipmentJSON)
	seedState(t, stub, "SWIFT_MT103-FA-1", faSettledMT103JSON("PAY-SHIP-FA-1", "LC-VERIFY-FA-1"))

	status, _, message := invokeMsg(t, stub, "SettlePayment",
		"PAY-SHIP-FA-1", "0", "0", "Deutsche Bank", "DEUTDEFF", "SWIFTFA1", "NBE-FA-1")
	if status == 200 || !strings.Contains(message, "NBE rate or retention-policy snapshot reference") {
		t.Fatalf("SettlePayment should reject an allocation without NBE snapshots: status %d, message %s", status, message)
	}
}

// faDocLCJSON is a full-shape LC (response-schema-safe, cf.
// legacyLCJSON) for the F-D behaviour test.
const faDocLCJSON = `{
	"lcId": "LC-FA-DOC-1", "contractId": "CONT-FA-DOC-1", "exporterId": "EXP-FA-1",
	"issuingBank": "CBE", "advisingBank": "CBE", "beneficiary": "Exporter FA",
	"amount": 10000, "currency": "USD", "status": "FOREX_ALLOCATED",
	"expiryDate": "2027-01-01", "requestDate": "2026-11-16T00:00:00Z",
	"approvalDate": "2026-11-16", "issueDate": "2026-11-16",
	"utilizationDate": "", "terms": "UCP600",
	"documents": [], "amendments": [], "amendmentCount": 0,
	"discrepancies": [], "discrepancyResolved": true,
	"negotiationStatus": "NOT_STARTED", "negotiationDate": "",
	"negotiatingBank": "", "approvedBy": "x", "approvedByMsp": "BanksMSP",
	"issuedBy": "x", "issuedByMsp": "BanksMSP",
	"lastUpdatedBy": "x", "lastUpdatedByMsp": "BanksMSP",
	"createdAt": "2026-11-16T00:00:00Z", "updatedAt": "2026-11-16T00:00:00Z"
}`

// TestSubmitLCDocumentsKeepsStatus (F-D): submitting documents attaches
// them to the LC and leaves the status FOREX_ALLOCATED — it must NOT
// become DOCUMENTS_SUBMITTED (a payment status; examine/release
// require FOREX_ALLOCATED then UTILIZED).
func TestSubmitLCDocumentsIsDisabled(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "ECTAMSP")
	seedState(t, stub, "LC_LC-FA-DOC-1", faDocLCJSON)

	status, _, message := invokeMsg(t, stub, "SubmitLCDocuments", "LC-FA-DOC-1", `["DOC-FA-1","DOC-FA-2"]`)
	if status == 200 || !strings.Contains(message, "disabled") {
		t.Fatalf("SubmitLCDocuments should direct exporters to SubmitPaymentDocuments: status %d, message %s", status, message)
	}

	status, payload := invoke(t, stub, "ReadLC", "LC-FA-DOC-1")
	if status != 200 {
		t.Fatalf("ReadLC: status %d, payload %s", status, payload)
	}
	if !strings.Contains(payload, `"status":"FOREX_ALLOCATED"`) {
		t.Fatalf("LC status changed after disabled legacy submission: %s", payload)
	}
	if strings.Contains(payload, "DOC-FA-1") || strings.Contains(payload, "DOC-FA-2") {
		t.Fatalf("disabled LC document submission must not attach files to the LC: %s", payload)
	}
}
