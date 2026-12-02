package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// ReadShipment runs response-schema validation, so seed a complete record in
// the same shape that CreateShipment writes instead of a minimal JSON stub.
func shipmentWorkflowFixture(t *testing.T, shipmentID, status string) string {
	t.Helper()
	shipment := CoffeeShipment{
		ShipmentID: shipmentID,
		ContractID: "CONTRACT-WORKFLOW-GUARD",
		ExporterID: "EXP-WORKFLOW-GUARD",
		BuyerID:    "BUYER-WORKFLOW-GUARD",
		Status:     status,
		ECXLots:    []string{},
		Documents:  []string{},
		CreatedAt:  time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC),
		UpdatedAt:  time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC),
	}
	raw, err := json.Marshal(shipment)
	if err != nil {
		t.Fatalf("marshal shipment fixture: %v", err)
	}
	return string(raw)
}

func TestUpdateShipmentStatusOnlyBooksAfterCustomsClearance(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "ShippingMSP")
	seedState(t, stub, "SHIPMENT_SHIP-WORKFLOW-GUARD", shipmentWorkflowFixture(t, "SHIP-WORKFLOW-GUARD", "CREATED"))

	code, message := invokeFull(t, stub, "UpdateShipmentStatus", "SHIP-WORKFLOW-GUARD", "FREIGHT_BOOKED")
	if code == 200 || !strings.Contains(message, "customs clearance") {
		t.Fatalf("CREATED -> FREIGHT_BOOKED should be refused with a clearance reason; got %d %s", code, message)
	}
	if got := readStatus(t, stub, "ReadShipment", "SHIP-WORKFLOW-GUARD"); got != "CREATED" {
		t.Fatalf("refused transition changed shipment status to %q", got)
	}

	seedState(t, stub, "SHIPMENT_SHIP-WORKFLOW-GUARD", shipmentWorkflowFixture(t, "SHIP-WORKFLOW-GUARD", "CUSTOMS_CLEARED"))
	code, message = invokeFull(t, stub, "UpdateShipmentStatus", "SHIP-WORKFLOW-GUARD", "FREIGHT_BOOKED")
	if code != 200 {
		t.Fatalf("CUSTOMS_CLEARED -> FREIGHT_BOOKED should succeed: %d %s", code, message)
	}

	code, message = invokeFull(t, stub, "UpdateShipmentStatus", "SHIP-WORKFLOW-GUARD", "DELIVERED")
	if code == 200 || !strings.Contains(message, "direct status changes are disabled") {
		t.Fatalf("direct transition to DELIVERED should be refused: %d %s", code, message)
	}
	if got := readStatus(t, stub, "ReadShipment", "SHIP-WORKFLOW-GUARD"); got != "FREIGHT_BOOKED" {
		t.Fatalf("refused direct delivery changed shipment status to %q", got)
	}
}

func TestUpdateShipmentLocationCannotAdvanceLifecycleAndIsAudited(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "ShippingMSP")
	seedState(t, stub, "SHIPMENT_SHIP-LOCATION-GUARD", shipmentWorkflowFixture(t, "SHIP-LOCATION-GUARD", "IN_TRANSIT"))

	code, message := invokeFull(t, stub, "UpdateShipmentLocation", "SHIP-LOCATION-GUARD", "Djibouti Port", "DELIVERED")
	if code == 200 || !strings.Contains(message, "cannot change shipment status") {
		t.Fatalf("location report advanced lifecycle status: %d %s", code, message)
	}
	if got := readStatus(t, stub, "ReadShipment", "SHIP-LOCATION-GUARD"); got != "IN_TRANSIT" {
		t.Fatalf("refused location status change left status %q", got)
	}

	code, message = invokeFull(t, stub, "UpdateShipmentLocation", "SHIP-LOCATION-GUARD", "Djibouti Port", "IN_TRANSIT")
	if code != 200 {
		t.Fatalf("location update at current status failed: %d %s", code, message)
	}

	raw, err := stub.GetState("SHIPMENT_SHIP-LOCATION-GUARD")
	if err != nil || raw == nil {
		t.Fatalf("read shipment after location update: %v (nil=%v)", err, raw == nil)
	}
	var shipment struct {
		Status          string `json:"status"`
		CurrentLocation string `json:"currentLocation"`
	}
	if err := json.Unmarshal(raw, &shipment); err != nil {
		t.Fatalf("unmarshal shipment: %v", err)
	}
	if shipment.Status != "IN_TRANSIT" || shipment.CurrentLocation != "Djibouti Port" {
		t.Fatalf("location report produced status=%q location=%q", shipment.Status, shipment.CurrentLocation)
	}

	audit, err := stub.GetState("AUDIT_SHIPMENT_SHIP-LOCATION-GUARD_tx-UpdateShipmentLocation-full")
	if err != nil || audit == nil {
		t.Fatalf("location update did not create an audit log: %v (nil=%v)", err, audit == nil)
	}
}

func TestLegacyConfirmDeliveryCannotSkipPostDeliveryWorkflow(t *testing.T) {
	stub := newTestStub(t)
	setTestCreator(t, stub, "ShippingMSP")
	seedState(t, stub, "SHIPMENT_SHIP-LEGACY-DELIVERY", shipmentWorkflowFixture(t, "SHIP-LEGACY-DELIVERY", "DESTINATION_ARRIVED"))

	code, message := invokeFull(t, stub, "ConfirmDelivery", "SHIP-LEGACY-DELIVERY", "delivered")
	if code == 200 || !strings.Contains(message, "CompleteDelivery") {
		t.Fatalf("legacy ConfirmDelivery should require canonical completion: %d %s", code, message)
	}
	if got := readStatus(t, stub, "ReadShipment", "SHIP-LEGACY-DELIVERY"); got != "DESTINATION_ARRIVED" {
		t.Fatalf("legacy delivery changed shipment status to %q", got)
	}
}
