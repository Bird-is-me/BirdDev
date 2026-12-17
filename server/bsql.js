const MAX_ROWS = 500;
const MAX_EXPORT_ROWS = 10000;
const MAX_SQL_LENGTH = 20000;

export class BsqlError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'BsqlError';
    this.status = status;
  }
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function safeInteger(value) {
  if (typeof value === 'bigint') {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} bytes]`;
  return value === undefined ? null : String(value);
}

function normalizeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) out[key] = normalizeValue(value);
  return out;
}

function toSqliteValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return value;
  if (value === undefined) return null;
  return JSON.stringify(value);
}

export function createBsql(db) {
  const tableObjects = db.prepare(
    `SELECT name, type, sql
     FROM sqlite_master
     WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
  );
  const objectByName = db.prepare(
    `SELECT name, type, sql
     FROM sqlite_master
     WHERE name = ? AND type IN ('table', 'view')`,
  );

  function getObject(name) {
    const row = objectByName.get(String(name));
    if (!row) throw new BsqlError(404, `Table "${name}" was not found.`);
    return row;
  }

  function columnsFor(name) {
    try {
      return db
        .prepare(`PRAGMA table_info(${quoteIdent(name)})`)
        .all()
        .map((column) => ({
          name: column.name,
          type: column.type || '',
          notNull: Boolean(column.notnull),
          primaryKey: Number(column.pk) > 0,
          defaultValue: column.dflt_value ?? null,
        }));
    } catch (err) {
      throw new BsqlError(400, `Unable to read columns for "${name}": ${err.message}`);
    }
  }

  function rowCount(name) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(name)}`).get();
    return safeInteger(row.count);
  }

  return {
    listTables() {
      try {
        return tableObjects.all().map((object) => ({
          name: object.name,
          type: object.type,
          sql: object.sql || '',
          columns: columnsFor(object.name),
          rowCount: rowCount(object.name),
        }));
      } catch (err) {
        if (err instanceof BsqlError) throw err;
        throw new BsqlError(400, `Unable to list tables: ${err.message}`);
      }
    },

    query(sql) {
      if (typeof sql !== 'string' || !sql.trim()) {
        throw new BsqlError(400, 'Enter a SQL statement to run.');
      }
      const statement = sql.trim();
      if (statement.length > MAX_SQL_LENGTH) {
        throw new BsqlError(413, 'SQL statement is too long.');
      }
      try {
        const prepared = db.prepare(statement);
        const columns = prepared.columns().map((column) => column.name);
        if (columns.length > 0) {
          const rows = [];
          let truncated = false;
          for (const row of prepared.iterate()) {
            if (rows.length >= MAX_ROWS) {
              truncated = true;
              break;
            }
            rows.push(normalizeRow(row));
          }
          return { kind: 'rows', columns, rows, truncated };
        }
        const info = prepared.run();
        return {
          kind: 'exec',
          changes: safeInteger(info.changes),
          lastInsertRowid: safeInteger(info.lastInsertRowid),
        };
      } catch (err) {
        throw new BsqlError(400, `SQL error: ${err.message}`);
      }
    },

    tableRows(name, { limit = 100, offset = 0 } = {}) {
      const object = getObject(name);
      const safeLimit = Math.min(500, Math.max(1, Number.parseInt(limit, 10) || 100));
      const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
      const quoted = quoteIdent(object.name);
      let rows;
      let rowidAvailable = true;
      let prepared;
      try {
        prepared = db.prepare(
          `SELECT rowid AS __rowid, * FROM ${quoted} LIMIT ? OFFSET ?`,
        );
        rows = prepared.all(safeLimit, safeOffset);
      } catch (err) {
        rowidAvailable = false;
        try {
          prepared = db.prepare(`SELECT * FROM ${quoted} LIMIT ? OFFSET ?`);
          rows = prepared.all(safeLimit, safeOffset);
        } catch (fallbackErr) {
          throw new BsqlError(400, `Unable to read "${name}": ${fallbackErr.message}`);
        }
      }
      const allColumns = prepared.columns().map((column) => column.name);
      return {
        table: object.name,
        type: object.type,
        columns: columnsFor(object.name),
        rowidAvailable,
        resultColumns: allColumns.filter((column) => column !== '__rowid'),
        rows: rows.map((row) => normalizeRow(row)),
        total: rowCount(object.name),
        limit: safeLimit,
        offset: safeOffset,
      };
    },

    insertRow(name, values) {
      const object = getObject(name);
      if (object.type !== 'table') throw new BsqlError(400, 'Rows can only be added to tables.');
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        throw new BsqlError(400, 'Provide a JSON object of column values.');
      }
      const allowed = new Set(columnsFor(object.name).map((column) => column.name));
      const keys = Object.keys(values).filter((key) => values[key] !== undefined);
      if (keys.length === 0) throw new BsqlError(400, 'Provide at least one column value.');
      const unknown = keys.filter((key) => !allowed.has(key));
      if (unknown.length > 0) {
        throw new BsqlError(400, `Unknown column(s): ${unknown.join(', ')}.`);
      }
      try {
        const statement = db.prepare(
          `INSERT INTO ${quoteIdent(object.name)} (${keys.map(quoteIdent).join(', ')})
           VALUES (${keys.map(() => '?').join(', ')})`,
        );
        const info = statement.run(...keys.map((key) => toSqliteValue(values[key])));
        return {
          changes: safeInteger(info.changes),
          lastInsertRowid: safeInteger(info.lastInsertRowid),
        };
      } catch (err) {
        throw new BsqlError(400, `Insert failed: ${err.message}`);
      }
    },

    deleteRow(name, rowid) {
      const object = getObject(name);
      if (object.type !== 'table') throw new BsqlError(400, 'Rows can only be removed from tables.');
      const id = Number(rowid);
      if (!Number.isSafeInteger(id)) throw new BsqlError(400, 'A numeric row id is required.');
      try {
        const info = db.prepare(`DELETE FROM ${quoteIdent(object.name)} WHERE rowid = ?`).run(id);
        if (Number(info.changes) === 0) throw new BsqlError(404, 'Row was not found.');
        return { changes: safeInteger(info.changes) };
      } catch (err) {
        if (err instanceof BsqlError) throw err;
        throw new BsqlError(400, `Delete failed: ${err.message}`);
      }
    },

    exportTable(name) {
      const object = getObject(name);
      try {
        const statement = db.prepare(`SELECT * FROM ${quoteIdent(object.name)}`);
        const columns = statement.columns().map((column) => column.name);
        const rows = [];
        let truncated = false;
        for (const row of statement.iterate()) {
          if (rows.length >= MAX_EXPORT_ROWS) {
            truncated = true;
            break;
          }
          rows.push(normalizeRow(row));
        }
        return {
          table: object.name,
          exportedAt: new Date().toISOString(),
          columns,
          rows,
          truncated,
        };
      } catch (err) {
        throw new BsqlError(400, `Export failed: ${err.message}`);
      }
    },
  };
}
