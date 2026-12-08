package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadChaincodeTLSPropertiesFailsClosedInProduction(t *testing.T) {
	t.Setenv("NODE_ENV", "production")
	t.Setenv("CHAINCODE_TLS_DISABLED", "true")
	if _, err := loadChaincodeTLSProperties(); err == nil {
		t.Fatal("expected production to reject disabled chaincode TLS")
	}

	t.Setenv("CHAINCODE_TLS_DISABLED", "false")
	t.Setenv("CHAINCODE_TLS_CERT_FILE", filepath.Join(t.TempDir(), "missing-cert.pem"))
	t.Setenv("CHAINCODE_TLS_KEY_FILE", filepath.Join(t.TempDir(), "missing-key.pem"))
	if _, err := loadChaincodeTLSProperties(); err == nil {
		t.Fatal("expected production to reject missing chaincode TLS material")
	}
}

func TestLoadChaincodeTLSPropertiesAllowsDevelopmentWithoutTLSMaterial(t *testing.T) {
	t.Setenv("NODE_ENV", "development")
	t.Setenv("CHAINCODE_TLS_DISABLED", "false")
	t.Setenv("CHAINCODE_TLS_CERT_FILE", filepath.Join(t.TempDir(), "missing-cert.pem"))
	t.Setenv("CHAINCODE_TLS_KEY_FILE", filepath.Join(t.TempDir(), "missing-key.pem"))

	properties, err := loadChaincodeTLSProperties()
	if err != nil {
		t.Fatalf("development should allow missing TLS material: %v", err)
	}
	if !properties.Disabled {
		t.Fatal("expected TLS to remain disabled in development without certificates")
	}
}

func TestLoadChaincodeTLSPropertiesRejectsInvalidProductionKeyPair(t *testing.T) {
	certPath := filepath.Join(t.TempDir(), "server.crt")
	keyPath := filepath.Join(t.TempDir(), "server.key")
	if err := os.WriteFile(certPath, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, []byte("not a private key"), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("NODE_ENV", "production")
	t.Setenv("CHAINCODE_TLS_DISABLED", "false")
	t.Setenv("CHAINCODE_TLS_CERT_FILE", certPath)
	t.Setenv("CHAINCODE_TLS_KEY_FILE", keyPath)
	if _, err := loadChaincodeTLSProperties(); err == nil {
		t.Fatal("expected production to reject invalid chaincode TLS key pair")
	}
}
