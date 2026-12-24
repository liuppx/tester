const stages = new Set([
  'preflight',
  'transport',
  'http_response',
  'response_validation',
  'configuration_validation',
]);
const codes = new Set([
  'assistant_not_installed',
  'invalid_messages',
  'provider_not_configured',
  'request_failed',
  'http_error',
  'invalid_response',
  'configuration_invalid',
]);

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boundedText(value: unknown, length: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, length) : null;
}

/** Keep the model failure in the assertion while exporting only bounded diagnostic fields. */
export async function summarizeProjectAIFailure(
  result: unknown,
  readFailures: () => Promise<unknown>,
): Promise<string> {
  const data = object(object(result).data);
  const diagnostics = (Array.isArray(data.failure_diagnostics) ? data.failure_diagnostics : [])
    .slice(0, 3)
    .map(object)
    .filter(
      (item) =>
        Number.isSafeInteger(item.id) &&
        Number(item.id) > 0 &&
        Number.isSafeInteger(item.attempt) &&
        Number(item.attempt) >= 1 &&
        Number(item.attempt) <= 3,
    )
    .map((item) => ({
      id: Number(item.id),
      attempt: Number(item.attempt),
      failure_stage:
        typeof item.failure_stage === 'string' && stages.has(item.failure_stage)
          ? item.failure_stage
          : 'unknown',
      failure_code:
        typeof item.failure_code === 'string' && codes.has(item.failure_code)
          ? item.failure_code
          : 'unknown',
      request_id: boundedText(item.request_id, 64),
      model_provider: boundedText(item.model_provider, 32),
      model: boundedText(item.model, 191),
      http_status:
        Number.isInteger(item.http_status) &&
        Number(item.http_status) >= 100 &&
        Number(item.http_status) <= 599
          ? Number(item.http_status)
          : null,
    }));
  let auditRecordIds: number[] = [];
  let auditLookup = diagnostics.length ? 'unavailable' : 'diagnostics_missing';
  if (diagnostics.length) {
    try {
      const failures = object(await readFailures());
      const items = object(failures.data).items;
      if (failures.ret === 1 && Array.isArray(items)) {
        const expectedIds = new Set(diagnostics.map((item) => item.id));
        auditRecordIds = [
          ...new Set(
            items
              .map(object)
              .map((item) => item.id)
              .filter((id): id is number => typeof id === 'number' && expectedIds.has(id)),
          ),
        ];
        auditLookup = auditRecordIds.length === expectedIds.size ? 'matched' : 'records_missing';
      }
    } catch {
      // A failed diagnostic read must not replace the original create failure or expose its error.
    }
  }
  return `Project AI diagnostics ${JSON.stringify({ diagnostics, auditLookup, auditRecordIds })}`;
}
