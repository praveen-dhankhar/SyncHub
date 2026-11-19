-- Adoption numbers for the deployed app, from existing tables (no tracking code).
--   psql "$DATABASE_URL" -f backend/scripts/usage.sql
-- Excludes the eval bot and its eval-* rooms.

-- Weekly: meetings held, distinct people in them (hosts + participants), transcripts captured.
WITH people AS (
  SELECT r."id" AS room_id, r."hostId" AS user_id FROM "Room" r
  UNION
  SELECT rp."roomId", rp."userId" FROM "RoomParticipant" rp
)
SELECT
  date_trunc('week', r."createdAt")::date AS week,
  COUNT(DISTINCT r."id") AS meetings,
  COUNT(DISTINCT p.user_id) AS active_users,
  COUNT(DISTINCT r."id") FILTER (WHERE r."transcript" IS NOT NULL) AS with_transcript,
  COUNT(DISTINCT r."id") FILTER (WHERE r."embeddingStatus" = 'completed') AS searchable
FROM "Room" r
JOIN people p ON p.room_id = r."id"
WHERE r."id" NOT LIKE 'eval-%'
GROUP BY 1
ORDER BY 1 DESC
LIMIT 12;

-- Totals.
SELECT
  COUNT(*) AS users,
  COUNT(*) FILTER (WHERE "createdAt" > now() - interval '7 days') AS new_last_7_days
FROM "User"
WHERE "email" NOT LIKE '%@synchub.local';
