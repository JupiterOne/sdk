import { ApiRequestConfig, RequestHeaders } from '../../src';

export function getExpectedRequestHeaders() {
  const expectedRequestConfig: ApiRequestConfig = {
    headers: {
      [RequestHeaders.CorrelationId]: expect.any(String),
    },
    retry: false,
  };

  return expectedRequestConfig;
}

/** `post` calls with JSON string bodies parsed, since upload batches are sent pre-serialized. */
export function postCalls(spy: { mock: { calls: any[][] } }) {
  return spy.mock.calls.map(([url, body, ...rest]) => [
    url,
    typeof body === 'string' ? JSON.parse(body) : body,
    ...rest,
  ]);
}
