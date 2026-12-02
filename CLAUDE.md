# JupiterOne SDK

## Decision Records

- [`docs/adr/`](docs/adr/README.md) holds the decision records. Read the
  relevant ones before changing what they govern.
- Accepted records are binding. Supersede one with a new record rather than
  editing it.
- Anything touching logging, error serialization, or HTTP client errors must
  follow [ADR 0001](docs/adr/0001-never-log-raw-request-headers.md): never log
  raw request headers or HTTP client error objects.
