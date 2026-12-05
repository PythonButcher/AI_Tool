/**
 * Client and contract helpers for Devstream private report publishing.
 *
 * All requests stay on the Hub/Devstream origin under
 * /api/publishing/v1/devstream-reports so the shared Datastream session cookie
 * remains in scope. POST routes send X-Datastream-CSRF from the Hub session.
 */

export const DEVSTREAM_REPORTS_API = '/api/publishing/v1/devstream-reports';
export const RDL_MAX_BYTES = 1024 * 1024;
export const MAX_COLUMNS = 100;
export const FIXED_RECIPIENT = 'user';

export const COLUMN_TYPE_OPTIONS = [
  { value: 'text', label: 'Text' },
  { value: 'integer', label: 'Integer' },
  { value: 'decimal', label: 'Decimal' },
  { value: 'date', label: 'Date' },
  { value: 'boolean', label: 'Boolean' },
];

export const FILTER_OPERATOR_OPTIONS = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Does not equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'gt', label: 'Greater than' },
  { value: 'gte', label: 'Greater than or equal' },
  { value: 'lt', label: 'Less than' },
  { value: 'lte', label: 'Less than or equal' },
  { value: 'is_null', label: 'Is empty' },
  { value: 'not_null', label: 'Is not empty' },
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})/;
const INTEGER_RE = /^-?\d+$/;
const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

export class ReportPublishError extends Error {
  constructor(message, { status = 0, code = 'request_failed' } = {}) {
    super(message);
    this.name = 'ReportPublishError';
    this.status = status;
    this.code = code;
  }
}

export function todayIsoDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatByteLength(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatExpiryTime(unixSeconds) {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds)) return '';
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function normalizeColumnType(type) {
  if (type === 'text' || type === 'integer' || type === 'decimal' || type === 'date' || type === 'boolean') {
    return type;
  }
  if (type === 'number' || type === 'float') return 'decimal';
  if (type === 'int') return 'integer';
  if (type === 'bool') return 'boolean';
  return 'text';
}

/**
 * Infers safe Devstream projection types for columns actually returned in an
 * Analytics result, preserving leading-zero text and literal strings.
 */
export function inferAnalyticsColumns(result, metadataFields = []) {
  const columns = Array.isArray(result?.columns) ? result.columns : [];
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  const metadataMap = new Map(
    (Array.isArray(metadataFields) ? metadataFields : []).map(field => [field.name, field.type]),
  );

  return columns.map((fieldName, index) => {
    const sampleValues = [];
    for (let i = 0; i < rows.length && sampleValues.length < 50; i += 1) {
      const val = rows[i]?.[fieldName];
      if (val !== null && val !== undefined && val !== '') {
        sampleValues.push(val);
      }
    }

    let inferred = 'text';
    if (sampleValues.length > 0) {
      if (sampleValues.every(v => typeof v === 'boolean')) {
        inferred = 'boolean';
      } else if (sampleValues.every(v => typeof v === 'number' && Number.isFinite(v))) {
        inferred = sampleValues.every(v => Number.isInteger(v)) ? 'integer' : 'decimal';
      } else if (sampleValues.every(v => typeof v === 'string' && ISO_DATE_RE.test(v.trim()))) {
        inferred = 'date';
      } else if (
        sampleValues.every(
          v => typeof v === 'string'
            && DECIMAL_RE.test(v.trim())
            && !/^0\d/.test(v.trim().replace(/^-/, '')),
        )
      ) {
        const metaType = metadataMap.get(fieldName);
        if (metaType === 'number') {
          inferred = sampleValues.every(v => INTEGER_RE.test(v.trim())) ? 'integer' : 'decimal';
        }
      }
    } else if (metadataMap.has(fieldName)) {
      inferred = normalizeColumnType(metadataMap.get(fieldName));
    }

    return {
      field: fieldName,
      id: `column-${index + 1}`,
      label: fieldName,
      type: inferred,
      selected: true,
    };
  });
}

/**
 * Converts Data Hub draft filter rows into Analytics structured filter rules.
 */
export function buildDataHubFilters(filterRows, fieldTypes) {
  const rules = [];
  for (const row of filterRows) {
    if (!row.field) continue;
    const operator = row.operator || 'eq';
    const fieldType = fieldTypes.get(row.field) || 'text';
    if (operator === 'is_null' || operator === 'not_null') {
      rules.push({ field: row.field, operator });
      continue;
    }
    const rawValue = typeof row.value === 'string' ? row.value.trim() : '';
    if (!rawValue) {
      throw new ReportPublishError(`Enter a filter value for "${row.field}".`, {
        status: 400,
        code: 'invalid_selection',
      });
    }
    if (fieldType === 'boolean') {
      const lowered = rawValue.toLowerCase();
      if (lowered !== 'true' && lowered !== 'false') {
        throw new ReportPublishError(`Filter for boolean field "${row.field}" must be true or false.`, {
          status: 400,
          code: 'invalid_selection',
        });
      }
      rules.push({ field: row.field, operator, value: lowered === 'true' });
    } else if (fieldType === 'date') {
      rules.push({ field: row.field, operator, value: rawValue, type: 'date' });
    } else if (fieldType === 'integer' || fieldType === 'decimal') {
      if (operator !== 'contains') {
        const num = Number(rawValue);
        if (!Number.isFinite(num)) {
          throw new ReportPublishError(`Filter for numeric field "${row.field}" must be a valid number.`, {
            status: 400,
            code: 'invalid_selection',
          });
        }
        rules.push({ field: row.field, operator, value: num });
      } else {
        rules.push({ field: row.field, operator, value: rawValue });
      }
    } else {
      rules.push({ field: row.field, operator, value: rawValue });
    }
  }
  return rules;
}

async function readJsonSafe(response) {
  if (response.status === 204) return null;
  try {
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function errorFromResponse(status, body, fallback) {
  const message = typeof body?.error === 'string' && body.error.trim() ? body.error.trim() : fallback;
  const code = typeof body?.code === 'string' && body.code.trim() ? body.code.trim() : 'request_failed';
  return new ReportPublishError(message, { status, code });
}

async function performFetch(url, options, fallbackMessage) {
  let response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        Accept: 'application/json',
        ...options?.headers,
      },
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ReportPublishError(
      'Devstream publishing service could not be reached. Check that the local service is running and try again.',
      { status: 0, code: 'network_error' },
    );
  }
  const body = await readJsonSafe(response);
  return { status: response.status, ok: response.ok, body, fallbackMessage };
}

export async function fetchDatasetFields(datasetId, { signal } = {}) {
  const { status, ok, body } = await performFetch(
    `${DEVSTREAM_REPORTS_API}/datasets/${encodeURIComponent(datasetId)}`,
    { method: 'GET', signal },
    'Could not load dataset fields for publishing.',
  );
  if (!ok || !body || !Array.isArray(body.fields)) {
    throw errorFromResponse(status, body, 'Could not load dataset fields for publishing.');
  }
  return {
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : datasetId,
    fields: body.fields.map(item => ({
      name: item.name,
      type: normalizeColumnType(item.type),
    })),
  };
}

export async function reviewDevstreamReport({ command, rdlFile = null, csrfToken, signal }) {
  const formData = new FormData();
  formData.append('command', JSON.stringify(command));
  if (rdlFile) {
    formData.append('rdl', rdlFile, rdlFile.name);
  }
  const { status, ok, body } = await performFetch(
    `${DEVSTREAM_REPORTS_API}/review`,
    {
      method: 'POST',
      headers: { 'X-Datastream-CSRF': csrfToken },
      body: formData,
      signal,
    },
    'Could not prepare the report review. Check the selection and try again.',
  );
  if (status !== 200 || !ok || !body || typeof body.review_id !== 'string' || !body.review_id) {
    throw errorFromResponse(status, body, 'Could not prepare the report review. Check the selection and try again.');
  }
  return body;
}

export async function fetchReviewRows(reviewId, offset, { signal } = {}) {
  const { status, ok, body } = await performFetch(
    `${DEVSTREAM_REPORTS_API}/reviews/${encodeURIComponent(reviewId)}/rows?offset=${encodeURIComponent(offset)}`,
    { method: 'GET', signal },
    'Could not load additional reviewed rows.',
  );
  if (status !== 200 || !ok || !body || !Array.isArray(body.rows)) {
    throw errorFromResponse(status, body, 'Could not load additional reviewed rows.');
  }
  return body;
}

export async function releaseDevstreamReport({ reviewId, confirmSnapshot, csrfToken, signal }) {
  const { status, body } = await performFetch(
    `${DEVSTREAM_REPORTS_API}/reviews/${encodeURIComponent(reviewId)}/release`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Datastream-CSRF': csrfToken,
      },
      body: JSON.stringify({ confirm_snapshot: Boolean(confirmSnapshot) }),
      signal,
    },
    'The Publishing Portal did not confirm the release. Retry when available.',
  );
  if (status !== 201) {
    throw errorFromResponse(status, body, 'The Publishing Portal did not confirm the release. Retry when available.');
  }
  if (
    !body
    || typeof body.publication_id !== 'string'
    || typeof body.version_id !== 'string'
    || typeof body.stable_url !== 'string'
    || typeof body.pinned_url !== 'string'
  ) {
    throw new ReportPublishError('The Portal receipt was incomplete. Retry the same release.', {
      status: 502,
      code: 'invalid_portal_response',
    });
  }
  return body;
}
