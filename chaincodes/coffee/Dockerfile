# Multi-stage build
FROM golang:1.26-alpine AS builder

WORKDIR /build

# Copy go mod files
COPY go.mod go.sum ./
RUN go mod download

# Copy source code
COPY . .

# Build the chaincode binary with static linking
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -a -installsuffix cgo -ldflags="-w -s" -o coffee .

# Final stage - minimal runtime image
FROM alpine:3.23

ENV NODE_ENV=production

# Update package repositories and install required runtime libraries
RUN apk update && apk add --no-cache ca-certificates

WORKDIR /app

# Copy the chaincode binary from builder
COPY --from=builder /build/coffee /app/chaincode

# Run without root privileges.
RUN chmod 0555 /app/chaincode \
    && addgroup -S chaincode \
    && adduser -S -G chaincode chaincode \
    && chown -R chaincode:chaincode /app

# Expose chaincode server port
EXPOSE 9999

USER chaincode

# Run the chaincode
CMD ["/app/chaincode"]
