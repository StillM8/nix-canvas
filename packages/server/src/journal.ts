/**
 * Durable job journal.
 *
 * From the report (§9.3): "A browser disconnect must not determine
 * deployment outcome. Job progress is persisted and reconnectable."
 *
 * This is an SQLite-backed journal using Node's built-in `node:sqlite`, so
 * there is no extra dependency and the state survives a controller restart.
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Job, JobPhase } from '@nixcanvas/protocol';

export interface JournalOptions {
  /** Path to the SQLite database file. */
  path: string;
}

export class JobJournal {
  readonly #db: DatabaseSync;

  constructor(opts: JournalOptions) {
    mkdirSync(dirname(opts.path), { recursive: true });
    this.#db = new DatabaseSync(opts.path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs (
        id          TEXT PRIMARY KEY,
        kind        TEXT NOT NULL,
        phase       TEXT NOT NULL,
        plan_digest TEXT,
        revision    TEXT,
        started_at  TEXT NOT NULL,
        finished_at TEXT,
        result      TEXT,
        error       TEXT
      );
      CREATE INDEX IF NOT EXISTS jobs_phase_idx ON jobs (phase);
      CREATE INDEX IF NOT EXISTS jobs_started_idx ON jobs (started_at);
    `);
  }

  /** Create a job in the queued phase and return its record. */
  create(kind: string, planDigest?: string, revision?: string): Job {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO jobs (id, kind, phase, plan_digest, revision, started_at)
         VALUES (?, ?, 'queued', ?, ?, ?)`,
      )
      .run(id, kind, planDigest ?? null, revision ?? null, startedAt);

    return {
      id,
      kind,
      phase: 'queued',
      planDigest,
      revision,
      startedAt,
    };
  }

  /** Move a job to a new phase. */
  setPhase(
    id: string,
    phase: JobPhase,
    extra?: { result?: unknown; error?: Job['error'] },
  ): void {
    const finishedAt =
      phase === 'succeeded' || phase === 'failed' || phase === 'cancelled'
        ? new Date().toISOString()
        : null;

    if (extra?.result !== undefined) {
      this.#db
        .prepare(
          `UPDATE jobs SET phase = ?, result = ?, finished_at = COALESCE(?, finished_at)
           WHERE id = ?`,
        )
        .run(phase, JSON.stringify(extra.result), finishedAt, id);
    } else if (extra?.error !== undefined) {
      this.#db
        .prepare(
          `UPDATE jobs SET phase = ?, error = ?, finished_at = COALESCE(?, finished_at)
           WHERE id = ?`,
        )
        .run(phase, JSON.stringify(extra.error), finishedAt, id);
    } else {
      this.#db
        .prepare(
          `UPDATE jobs SET phase = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?`,
        )
        .run(phase, finishedAt, id);
    }
  }

  /** Read one job. */
  get(id: string): Job | null {
    const row = this.#db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as
      Record<string, unknown> | undefined;
    if (!row) return null;
    return rowToJob(row);
  }

  /** List the most recent jobs, newest first. */
  list(limit = 50): Job[] {
    const rows = this.#db
      .prepare(`SELECT * FROM jobs ORDER BY started_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(rowToJob);
  }

  /**
   * Find jobs that were interrupted by a controller restart.
   *
   * A job left in 'running' when the controller died has an UNCERTAIN
   * outcome, not a failure. The report is explicit: "If the controller
   * loses contact after dispatching a step, the state is uncertain until
   * reconciled. Do not blindly repeat a potentially non-idempotent
   * migration." (report §9.3)
   */
  findUncertain(): Job[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM jobs WHERE phase = 'running' ORDER BY started_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToJob);
  }

  /** Mark interrupted jobs as unknown so the UI does not claim success. */
  markInterruptedAsUnknown(): number {
    const result = this.#db
      .prepare(`UPDATE jobs SET phase = 'unknown' WHERE phase = 'running'`)
      .run();
    return Number(result.changes ?? 0);
  }

  close(): void {
    this.#db.close();
  }
}

function rowToJob(row: Record<string, unknown>): Job {
  const job: Job = {
    id: String(row.id),
    kind: String(row.kind),
    phase: String(row.phase) as JobPhase,
    planDigest: row.plan_digest ? String(row.plan_digest) : undefined,
    revision: row.revision ? String(row.revision) : undefined,
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : undefined,
  };
  if (row.result) {
    try {
      job.result = JSON.parse(String(row.result));
    } catch {
      job.result = String(row.result);
    }
  }
  if (row.error) {
    try {
      job.error = JSON.parse(String(row.error));
    } catch {
      job.error = {
        category: 'internal',
        message: String(row.error),
      };
    }
  }
  return job;
}
