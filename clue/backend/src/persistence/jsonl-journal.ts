/**
 * Durable append-only journal for single-instance deployments.
 * Each record is checksummed and fsync'd before append resolves. A deployment
 * requiring multiple backend replicas must replace this adapter with a shared DB.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface JournalRecord<T = unknown> {
  readonly id: string;
  readonly stream: string;
  readonly sequence: number;
  readonly timestamp: number;
  readonly type: string;
  readonly payload: T;
  readonly checksum: string;
}

export class JsonlJournal {
  private readonly path: string;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly sequences = new Map<string, number>();
  private initialized?: Promise<void>;

  constructor(path: string) {
    if (!path || !path.trim()) throw new Error('journal_path_required');
    this.path = resolve(path);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return this.initialized;
    this.initialized = (async () => {
      await mkdir(dirname(this.path), { recursive: true });
      let source = '';
      try { source = await readFile(this.path, 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      for (const line of source.split('\n')) {
        if (!line) continue;
        const record = JSON.parse(line) as JournalRecord;
        const { checksum, ...unsigned } = record;
        const expected = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
        if (checksum !== expected || !Number.isSafeInteger(record.sequence) || record.sequence < 1) {
          throw new Error('journal_integrity_check_failed');
        }
        const current = this.sequences.get(record.stream) ?? 0;
        if (record.sequence !== current + 1) throw new Error('journal_sequence_gap');
        this.sequences.set(record.stream, record.sequence);
      }
    })();
    return this.initialized;
  }

  append<T>(stream: string, type: string, payload: T): Promise<JournalRecord<T>> {
    const operation = this.tail.then(async () => {
      await this.initialize();
      if (!stream.trim() || !type.trim()) throw new Error('journal_stream_and_type_required');
      const unsigned = {
        id: randomUUID(), stream, sequence: (this.sequences.get(stream) ?? 0) + 1,
        timestamp: Date.now(), type, payload,
      };
      const record: JournalRecord<T> = {
        ...unsigned,
        checksum: createHash('sha256').update(JSON.stringify(unsigned)).digest('hex'),
      };
      const file = await open(this.path, 'a', 0o600);
      try { await file.writeFile(JSON.stringify(record) + '\n', 'utf8'); await file.sync(); }
      finally { await file.close(); }
      this.sequences.set(stream, record.sequence);
      return record;
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }

  async read<T = unknown>(stream?: string): Promise<readonly JournalRecord<T>[]> {
    await this.tail;
    await this.initialize();
    let source = '';
    try { source = await readFile(this.path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return source.split('\n').filter(Boolean).map((line) => JSON.parse(line) as JournalRecord<T>)
      .filter((record) => stream === undefined || record.stream === stream);
  }

  async lastSequence(stream: string): Promise<number> {
    await this.initialize();
    return this.sequences.get(stream) ?? 0;
  }
}
