package main

import (
	"strings"
	"testing"
)

func TestInsuranceCertificateMustMatchShipmentContract(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "BanksMSP")
	seedState(t, stub, "SHIPMENT_SHIP-INS-LINK",
		`{"shipmentId":"SHIP-INS-LINK","contractId":"CONT-INS-LINK","exporterId":"EXP-INS-LINK","quantity":1000,"status":"CREATED"}`)

	args := []string{
		"INS-POLICY-LINK", "SHIP-INS-LINK", "CONT-INS-LINK", "INS-POLICY-LINK",
		"Test Insurance Co", "10000", "USD", "MARINE_CARGO", "Test Vessel", "VOY-1",
		"CONT-1", "Djibouti", "Hamburg", "Arabica coffee", "1000", "CIF", "Buyer", "Test Agent",
	}
	code, payload := invoke(t, stub, "IssueInsuranceCertificate", args...)
	if code != 200 {
		t.Fatalf("issue policy for linked contract: %d %s", code, payload)
	}

	args[0] = "INS-POLICY-MISMATCH"
	args[2] = "CONT-OTHER"
	code, payload = invokeFull(t, stub, "IssueInsuranceCertificate", args...)
	if code == 200 || !strings.Contains(payload, "does not match shipment contract") {
		t.Fatalf("issue policy for mismatched contract: %d %s, want contract mismatch refusal", code, payload)
	}
}
