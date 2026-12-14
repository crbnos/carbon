-- A job paused before the job pause history existed has no open pause. Open
-- one from the job's last change, the closest record of when it was paused.
-- It runs after the interceptor is attached, so no pause is missed between,
-- and it share-locks the jobs it reads: a resume meanwhile waits for it, then
-- closes the pause it opened.
INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt")
SELECT j."companyId", j."id", COALESCE(j."updatedAt", j."createdAt")
FROM "job" j
WHERE j."status" = 'Paused'
FOR SHARE OF j
ON CONFLICT ("jobId", "companyId") WHERE "resumedAt" IS NULL DO NOTHING;
