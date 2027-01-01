import assert from 'node:assert/strict';

const jsonColumns = new Set(['mapping_schema','mapping_fields','schema_definition','source_record','evidence']);

// Only pass table and column names defined by catalog seed code.
// PostgreSQL compares values in their actual SQL types (including JSONB and numeric).
export async function seedRow(client, mode, table, identity, data = {}) {
  const fields = {...identity, ...data};
  const columns = Object.keys(fields);
  const values = columns.map(k => jsonColumns.has(k) ? JSON.stringify(fields[k]) : fields[k]);
  const predicate = names => names.map(k => k + ' IS NOT DISTINCT FROM $' + (columns.indexOf(k) + 1)).join(' AND ');
  const previous = await client.query(
    'SELECT *, (' + predicate(columns) + ') AS matches FROM device_catalog.' + table + ' WHERE ' + predicate(Object.keys(identity)), values);
  if (previous.rowCount) {
    assert.equal(previous.rowCount, 1, 'Ambiguous ' + table + ' identity');
    assert.ok(previous.rows[0].matches, 'Conflicting ' + table + ' data at ' + JSON.stringify(identity));
    return previous.rows[0];
  }
  assert.equal(mode, 'apply', 'Missing ' + table + ' data at ' + JSON.stringify(identity));
  const inserted = await client.query('INSERT INTO device_catalog.' + table + ' (' + columns.join(',') + ') VALUES (' +
    columns.map((_, i) => '$' + (i + 1)).join(',') + ') RETURNING *', values);
  return inserted.rows[0];
}
