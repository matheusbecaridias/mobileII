export async function initializeDatabase(db) {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS audio_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Pessoal',
      file_uri TEXT NOT NULL,
      created_at TEXT NOT NULL,
      duration_seconds REAL,
      source TEXT NOT NULL DEFAULT 'recording',
      mime_type TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audio_records_created_at
      ON audio_records(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audio_records_category
      ON audio_records(category);
  `);
}

export async function listAudioRecords(db) {
  return db.getAllAsync(
    `SELECT id, title, category, file_uri, created_at, duration_seconds, source, mime_type
     FROM audio_records
     ORDER BY datetime(created_at) DESC, id DESC`
  );
}

export async function createAudioRecord(db, record) {
  const result = await db.runAsync(
    `INSERT INTO audio_records
      (title, category, file_uri, created_at, duration_seconds, source, mime_type)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    record.title.trim(),
    (record.category || 'Pessoal').trim() || 'Pessoal',
    record.file_uri,
    record.created_at || new Date().toISOString(),
    record.duration_seconds ?? null,
    record.source || 'recording',
    record.mime_type || null
  );
  return result.lastInsertRowId;
}

export async function updateAudioRecord(db, id, changes) {
  await db.runAsync(
    `UPDATE audio_records
     SET title = ?, category = ?
     WHERE id = ?`,
    changes.title.trim(),
    (changes.category || 'Pessoal').trim() || 'Pessoal',
    id
  );
}

export async function deleteAudioRecord(db, id) {
  await db.runAsync('DELETE FROM audio_records WHERE id = ?', id);
}
