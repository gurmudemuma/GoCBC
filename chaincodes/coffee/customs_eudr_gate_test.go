package main

import (
	"strings"
	"testing"
)

func TestCustomsDeclarationUsesLinkedShipmentEUDRState(t *testing.T) {
	tests := []struct {
		name                string
		shipmentCompliant   bool
		declaredCompliant   string
		wantSuccess         bool
		wantErrorContaining string
	}{
		{
			name:                "required EUDR is pending",
			shipmentCompliant:   false,
			declaredCompliant:   "false",
			wantErrorContaining: "requires verified EUDR compliance",
		},
		{
			name:                "request cannot claim a different result",
			shipmentCompliant:   true,
			declaredCompliant:   "false",
			wantErrorContaining: "must match shipment",
		},
		{
			name:              "verified shipment is accepted",
			shipmentCompliant: true,
			declaredCompliant: "true",
			wantSuccess:       true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			stub := newTestStub(t)
			setTestCreator(t, stub, "CustomsMSP")
			shipmentCompliant := "false"
			if tt.shipmentCompliant {
				shipmentCompliant = "true"
			}
			seedState(t, stub, "CONTRACT_CONT-CUSTOMS-EUDR",
				`{"contractId":"CONT-CUSTOMS-EUDR","exporterId":"EXP-CUSTOMS-EUDR","eudrRequired":true,"documents":[]}`)
			seedState(t, stub, "SHIPMENT_SHIP-CUSTOMS-EUDR",
				`{"shipmentId":"SHIP-CUSTOMS-EUDR","contractId":"CONT-CUSTOMS-EUDR","exporterId":"EXP-CUSTOMS-EUDR","status":"PERMIT_ISSUED","eudrCompliant":`+shipmentCompliant+`}`)

			code, payload := invokeFull(t, stub, "SubmitCustomsDeclaration",
				"DECL-CUSTOMS-EUDR", "SHIP-CUSTOMS-EUDR", "EXP-CUSTOMS-EUDR",
				"STANDARD", "0901.21", "1000", "10000", "USD", "Germany", "Djibouti Port", tt.declaredCompliant)
			if tt.wantSuccess {
				if code != 200 {
					t.Fatalf("submit: %d %s", code, payload)
				}
				return
			}
			if code == 200 || !strings.Contains(payload, tt.wantErrorContaining) {
				t.Fatalf("submit: %d %s, want refusal containing %q", code, payload, tt.wantErrorContaining)
			}
		})
	}
}
