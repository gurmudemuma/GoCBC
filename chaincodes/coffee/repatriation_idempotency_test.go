package main

import (
	"strings"
	"testing"
)

func TestRecordRepatriationRejectsDuplicateBankEvidence(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "REP-IDEMPOTENT",
		`{"repatriationId":"REP-IDEMPOTENT","status":"PARTIAL","repatriationEntries":[{"swiftReference":"SWIFT-REF-1","bankCertificate":"CERT-1"}]}`)

	code, payload := invokeFull(t, stub, "RecordRepatriation",
		"REP-IDEMPOTENT", "10", "15", "150", " swift-ref-1 ", "cert-1")
	if code == 200 || !strings.Contains(strings.ToLower(payload), "already been recorded") {
		t.Fatalf("duplicate evidence: %d %s, want rejection as duplicate", code, payload)
	}
}
