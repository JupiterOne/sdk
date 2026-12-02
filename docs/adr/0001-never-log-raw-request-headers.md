# 0001: Never log raw request headers or HTTP client errors

## Status

Accepted

## Context

The runtime logger's `err` serializer used to set `stack` to
`util.inspect(err, false, 10)`. Inspect walks `err.cause` and every own
property, so an HTTP client error anywhere in the cause chain (for example an
axios error's `config.headers`, or the `_header` text of the underlying
`ClientRequest`) could put request headers, including `Authorization` and API
key headers, into log output. The same happens when an error graph is passed
through `JSON.stringify`, since axios errors serialize their request config.

## Decision

- Never log raw request headers, request config, or raw HTTP client error
  objects (axios, got or fetch errors, `ClientRequest`, `IncomingMessage`): not
  directly, not via `cause`, and not via `util.inspect` or `JSON.stringify` of
  an error graph.
- Log only allowlisted fields: `name`, `message`, `stack`, `code`, `signal`,
  HTTP `status`/`statusText`, `method`, and a URL without query string, fragment
  or credentials.
- The runtime `err` serializer
  (`packages/integration-sdk-runtime/src/logger/serializeError.ts`) enforces
  this: it reads the allowlist from the error and up to five causes, never walks
  objects, and scrubs credential patterns from every string field. Event
  descriptions get the same scrub.
- Tests that touch logging or error serialization must assert that secrets are
  absent from the output, using an error that really carries them.

## Consequences

- Log records no longer include arbitrary error properties; add a field to the
  allowlist when it is needed, never a general object walk.
- Credential scrubbing is defense in depth. It can miss formats it does not
  know, so the allowlist is the primary control.
- Errors logged under a field other than `err` bypass the serializer.

## What it does not cover

- Errors or request objects logged under a field other than `err`, e.g.
  `logger.info({ error: axiosErr })`: the serializer never sees them and axios
  `toJSON` includes the request config. Callers must log `{ err }` or pick
  fields themselves.
- Response bodies, entity data, and integration instance config (masked
  separately by the instance config serializer).
- Loggers integrations create outside the SDK.
