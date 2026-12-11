// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: a long-running video job (transcribe + translate a sermon) is
// processed asynchronously. Instead of a message broker, the queue lives in
// PostgreSQL. Jobs are claimed atomically with `FOR UPDATE SKIP LOCKED`, so
// multiple workers can poll the same table without stepping on each other, and
// a restart cannot lose work — stale "processing" jobs are recovered on boot.
//
// This is a simplified sketch; the real model has more fields and states.
// ---------------------------------------------------------------------------

const pool = require("./pool"); // a pg Pool (illustrative)

const STATUS = { QUEUED: "en_cola", PROCESSING: "procesando", DONE: "listo", ERROR: "error" };

async function claimNextJob() {
  const res = await pool.query(
    `WITH cte AS (
       SELECT id FROM video_jobs
       WHERE status = $1
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE video_jobs
     SET status = $2, started_at = NOW(), progreso = 0, updated_at = NOW()
     WHERE id IN (SELECT id FROM cte)
     RETURNING id, source_lang, target_lang, video_path`,
    [STATUS.QUEUED, STATUS.PROCESSING]
  );
  return res.rows[0] || null; // null = nothing to do
}

async function recoverStaleJobs(maxMinutes = 5) {
  // Mark as errored the jobs a dead worker left "processing".
  await pool.query(
    `UPDATE video_jobs
     SET status = $1, error = $2, updated_at = NOW()
     WHERE status = $3 AND started_at < NOW() - make_interval(mins => $4)`,
    [STATUS.ERROR, "Interrupted by a server restart", STATUS.PROCESSING, maxMinutes]
  );
}

// Worker loop (simplified): recover on boot, then poll + process.
async function run() {
  await recoverStaleJobs();
  while (true) {
    const job = await claimNextJob();
    if (!job) {
      await sleep(2000); // idle backoff
      continue;
    }
    await process(job); // set progress + final status; catch errors -> STATUS.ERROR
  }
}

module.exports = { claimNextJob, recoverStaleJobs, STATUS };
