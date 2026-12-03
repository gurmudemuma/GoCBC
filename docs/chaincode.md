# Chaincode (`coffee`)

| Property | Value |
|----------|--------|
| Language | Go |
| Package | `chaincodes/coffee/` |
| Deploy name | `coffee` |
| Channel | `coffeechannel` |
| Runtime | CCAAS (`chaincodes/coffee/connection.json`, compose service `coffee-chaincode`) |

Entry: `main.go` registers `CoffeeContract` via `contractapi`.

## Source files (domains)

| File | Responsibility |
|------|----------------|
| `main.go` | Exporters, contracts, core shipments, queries |
| `banking.go` | Letter of credit |
| `payment.go` | Payments and settlement |
| `forex.go`, `repatriation.go`, `nbe_retention.go` | Forex and retention |
| `swift.go` | SWIFT records |
| `customs.go` | Customs |
| `quality.go`, `inspection.go`, `permit.go` | Quality and permits |
| `documents.go`, `signature.go` | Document hashes and signatures |
| `phytosanitary.go`, `insurance.go`, `advance.go` | Certificates and advances |
| `bordercrossing.go`, `courier.go`, `consignment.go`, `collection.go` | Logistics |
| `ecx.go`, `eudr.go` | ECX and EUDR |
| `migrate.go`, `validation.go`, `errors.go` | Migration and validation |

CouchDB indexes: `chaincodes/coffee/META-INF/statedb/couchdb/indexes/`.

## API coupling

Route handlers call `FabricService.invokeChaincode` / `queryChaincode` with function names matching Go transaction methods. When debugging E2E failures, compare API error text with chaincode validation in the corresponding `.go` file (status guards are strict, e.g. LC status before forex allocate or amend).