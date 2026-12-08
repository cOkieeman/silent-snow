/** Move v20.0 campaign headers and cached snapshots to v22.0 without replaying history.
 * The campaign table is rebuilt with foreign keys temporarily off, as in migration 005.
 * Retain rowids so campaigns with the same activity time keep their list order. */
export const migration006 = [
  `CREATE TABLE xl_campaigns_v22 (
    id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
    active_branch_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.active_branch_id')) VIRTUAL NOT NULL,
    session_revision INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.session_revision')) VIRTUAL NOT NULL,
    CHECK(json_extract(payload,'$.campaign_id') IS id AND json_extract(payload,'$.story_version') IS 'v22.0'),
    CHECK(typeof(session_revision)='integer' AND session_revision>=0),
    FOREIGN KEY(id,active_branch_id) REFERENCES xl_branches(campaign_id,id) DEFERRABLE INITIALLY DEFERRED
  )`,
  `INSERT INTO xl_campaigns_v22(rowid, id, payload)
    SELECT rowid, id, json_set(payload, '$.story_version', 'v22.0') FROM xl_campaigns`,
  `DROP TABLE xl_campaigns`,
  `ALTER TABLE xl_campaigns_v22 RENAME TO xl_campaigns`,
  `CREATE TRIGGER xl_campaign_revision BEFORE UPDATE ON xl_campaigns
    WHEN NEW.session_revision < OLD.session_revision OR
      (NEW.active_branch_id IS NOT OLD.active_branch_id AND NEW.session_revision <= OLD.session_revision)
    BEGIN SELECT RAISE(ABORT,'stale campaign revision'); END`,
  `CREATE INDEX xl_latest_campaign ON xl_campaigns(json_extract(payload,'$.updated_at') DESC)`,
  `UPDATE xl_operations
    SET payload = json_set(payload, '$.result.snapshot.story_version', 'v22.0')
    WHERE json_extract(payload, '$.result.ok') = 1
      AND json_extract(payload, '$.result.snapshot.story_version') IS 'v20.0'`,
];
