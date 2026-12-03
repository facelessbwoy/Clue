// Example only. Classify structured data; never return provider messages or payloads.
export function classifyError(error) {
  if (error?.code === 'ETIMEDOUT') return 'PROVIDER_TIMEOUT';
  if (error?.status === 401 || error?.status === 403) return 'PROVIDER_AUTH_ERROR';
  if (error?.status === 429) return 'PROVIDER_RATE_LIMIT';
  return 'PROVIDER_UNKNOWN_ERROR';
}
