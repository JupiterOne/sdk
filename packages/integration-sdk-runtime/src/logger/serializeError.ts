const MAX_CAUSE_DEPTH = 5;
const REDACTED = '[REDACTED]';

export interface SerializedError {
  name?: string;
  message?: string;
  stack?: string;
  code?: string | number;
  signal?: string;
  status?: string | number;
  statusText?: string;
  method?: string;
  url?: string;
  endpoint?: string;
  cause?: SerializedError;
}

export type SerializedErrorValue =
  | SerializedError
  | string
  | number
  | boolean
  | null
  | undefined;

const CREDENTIAL_PATTERNS: [RegExp, string][] = [
  [
    /\b((?:proxy-)?authorization|x-api-key|api-key|x-auth-token)(["']?\s*:\s*["']?)[^"'\r\n]+/gi,
    `$1$2${REDACTED}`,
  ],
  [/\b(token\s+token=)["']?[^\s"',;&]+["']?/gi, `$1${REDACTED}`],
  [/\b(bearer|basic|ssws)\s+[A-Za-z0-9._~+/-]{8,}=*/gi, `$1 ${REDACTED}`],
  [
    /([?&](?:api[_-]?key|apikey|access[_-]?token|token|client[_-]?secret|password|secret|signature|sig|key)=)[^&\s"'#]+/gi,
    `$1${REDACTED}`,
  ],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, `$1${REDACTED}@`],
];

export function redactCredentials(text: string): string {
  return CREDENTIAL_PATTERNS.reduce(
    (redacted, [pattern, replacement]) =>
      redacted.replace(pattern, replacement),
    text,
  );
}

export function serializeError(err: unknown): SerializedErrorValue {
  if (isObject(err)) return describeErrorChain(err, new Set(), 0);
  if (typeof err === 'string') return redactCredentials(err);
  if (typeof err === 'number' || typeof err === 'boolean') return err;
  return err === null || err === undefined ? err : String(err);
}

function describeErrorChain(
  err: object,
  seen: Set<object>,
  depth: number,
): SerializedError {
  seen.add(err);
  const described = describeError(err);
  const cause = readProperty(err, 'cause');
  if (isObject(cause) && !seen.has(cause) && depth < MAX_CAUSE_DEPTH) {
    described.cause = describeErrorChain(cause, seen, depth + 1);
  }
  return described;
}

function describeError(err: object): SerializedError {
  const response = readProperty(err, 'response');
  const config = readProperty(err, 'config');
  const options = readProperty(err, 'options');

  return {
    name: readString(err, 'name'),
    message: readString(err, 'message'),
    stack: readString(err, 'stack'),
    code: readStringOrNumber(err, 'code'),
    signal: readString(err, 'signal'),
    status: firstDefined(
      readStringOrNumber(err, 'status'),
      readStringOrNumber(err, 'statusCode'),
      readStringOrNumber(response, 'status'),
      readStringOrNumber(response, 'statusCode'),
    ),
    statusText: firstDefined(
      readString(err, 'statusText'),
      readString(response, 'statusText'),
      readString(response, 'statusMessage'),
    ),
    method: firstDefined(
      readString(config, 'method'),
      readString(options, 'method'),
      readString(err, 'method'),
    ),
    url: firstDefined(
      readUrl(config, 'url'),
      readUrl(options, 'url'),
      readUrl(err, 'url'),
      readUrl(response, 'url'),
    ),
    endpoint: readUrl(err, 'endpoint'),
  };
}

function isObject(value: unknown): value is object {
  return (
    (typeof value === 'object' && value !== null) || typeof value === 'function'
  );
}

function readProperty(value: unknown, key: string): unknown {
  if (!isObject(value)) return undefined;
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

function readString(value: unknown, key: string): string | undefined {
  const property = readProperty(value, key);
  return typeof property === 'string' ? redactCredentials(property) : undefined;
}

function readStringOrNumber(
  value: unknown,
  key: string,
): string | number | undefined {
  const property = readProperty(value, key);
  return typeof property === 'number' ? property : readString(value, key);
}

function readUrl(value: unknown, key: string): string | undefined {
  const property = readProperty(value, key);
  const url = property instanceof URL ? property.href : property;
  return typeof url === 'string' ? redactCredentials(stripUrl(url)) : undefined;
}

function stripUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

function firstDefined<T>(...values: (T | undefined)[]): T | undefined {
  return values.find((value) => value !== undefined);
}
