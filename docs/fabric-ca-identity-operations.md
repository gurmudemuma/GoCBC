# Fabric CA identities for consortium portals

The API supports two identity paths:

- **Local development:** `api/src/scripts/provisionLocalPortalIdentities.ts`
  issues distinct test identities using the local cryptogen MSP CA keys. It
  refuses to run in production. Never mount those CA private keys in a
  production API deployment. The generated certificates intentionally omit
  an Extended Key Usage restriction: Fabric peers reject client-auth-only
  certificates when validating a transaction creator.
- **Production:** `CryptoUserService` registers and enrolls each portal user
  through the CA belonging to that user's organization. The user's generated
  private key is stored under `user-<MSP>-<userId>` in the API Fabric wallet.
  Signing rejects missing, expired, mismatched, or untrusted identities; it
  does not fall back to an organization admin in production.

## Required production configuration

Configure these values independently for each organization key: `ECTA`,
`ECX`, `BANKS`, `NBE`, `CUSTOMS`, and `SHIPPING`.

| Variable | Purpose |
|---|---|
| `FABRIC_CA_URL_<ORG>` | Organization's Fabric CA HTTPS endpoint |
| `FABRIC_CA_NAME_<ORG>` | CA name expected by the Fabric CA client |
| `FABRIC_CA_TLS_CA_<ORG>` | Read-only path to the TLS server trust CA bundle |
| `FABRIC_CA_AFFILIATION_<ORG>` | Existing CA affiliation for newly registered identities |
| `FABRIC_MSP_CA_ROOT_<ORG>` | Read-only MSP root bundle used to validate issued signing certificates |
| `FABRIC_MSP_CA_INTERMEDIATE_<ORG>` | Optional read-only MSP intermediate CA bundle |

The CA TLS trust bundle and MSP signing trust bundle serve different purposes;
do not assume they are interchangeable. Production CA URLs must use HTTPS.
Each CA and MSP bundle must contain valid CA certificates. CA and MSP trust
paths must be mounted into the API container read-only.

Set `NODE_ENV=production`, `FABRIC_REQUIRE_USER_IDENTITIES=true`, and
`FABRIC_DEV_LOCAL_MSP_IDENTITIES=false`. Supply
`FABRIC_WALLET_ENCRYPTION_KEY` from a secrets manager; it must be a canonical
base64 encoding of exactly 32 random bytes. The filesystem wallet uses
AES-256-GCM and rejects plaintext entries in production. Keep the key
independent from and separately protected from the persistent
`FABRIC_WALLET_PATH` volume. Back up and rotate the wallet/key pair under
organizational key-management controls; losing the key makes wallet entries
unreadable and requires CA re-enrollment. Do not reuse the development wallet
or copy cryptogen CA private keys or local development identity records into
production.

## Organization registrar identities

For each MSP, the wallet must contain the organization-approved registrar
identity at `admin-<MSP_ID>` (for example `admin-ECTAMSP`). The registrar must
be issued by that organization's CA and limited to the required affiliation
and registration operations. It must not be a CA server signing key or a
consortium-wide superuser credential.

The CA registrar policy must allow registering `client` identities with the
`userID`, `role`, `organization`, and optional `email` attributes used by the
API. It must also permit enrollment, reenrollment, revocation, and CRL
generation as required by the lifecycle operations. CA affiliations must
already exist. The CA and organization must approve these permissions and
registrar credentials before the API is enabled.

Registrar wallet entries contain private keys. Provision them using the
organization's approved secrets/key-management process, restrict API access to
the wallet volume, and rotate registrar identities through the CA. Wallet
encryption protects stored entries, but keys are decrypted in API process
memory for signing. Deployments whose policy requires keys to remain in an HSM
must integrate an HSM-backed Fabric wallet/signing provider before production
use.

## Enrollment and lifecycle

1. Apply the identity-registry migrations, including migration 034 and its
   forward-compatible extensions.
2. Verify each CA endpoint, TLS root, MSP root/intermediate chain, affiliation,
   registrar wallet label, and organization/MSP mapping with the owning
   consortium member.
3. Enroll a user through `POST /api/v1/crypto-users/enroll` as an authorized
   administrator belonging to that user's MSP. The API verifies that the
   submitted user details match the database record; it generates a unique CA
   enrollment ID and stores the resulting certificate/key mapping.
4. Confirm the user's identity is active and that signing resolves to the
   user's own wallet label. Do not treat successful CA enrollment alone as
   proof that transactions meet channel endorsement policy.
5. On role or organization changes, revoke the old identity with its issuing
   MSP before enrolling the new one. On revocation, the organization must
   publish and commit the updated MSP CRL through a channel configuration
   update; generating a CRL alone does not make peers reject the certificate.
6. Renew certificates through the issuing MSP and verify the updated mapping
   and signing identity before resuming operations.

## Production rollout gate

This repository contains the production CA client path and fail-closed
configuration checks, but no consortium CA endpoints, trust bundles,
affiliations, registrar identities, or HSM integration are provided here.
Those are organization-controlled deployment inputs. Production readiness
must be verified in a consortium staging network with each member's CA and
channel MSP configuration before enabling portal signing or approval flows.
