-- UNDO of the one-time correction for booking MIB-D109A39F9040 (server/avaFordVisitCorrection.ts, owner-approved 2026-12-10).
-- Run ONLY with the owner's explicit approval, by the owner or Manus, in the production database's SQL editor.
-- It puts the visit back exactly where the Dec 6 mistake left it: Dec 9 at 12:30 PM, not completed.
-- It sends nothing. Tested on a local throwaway database (server/avaFordVisitCorrection.localdb.test.ts).
--
-- Not undone on purpose:
--   * the explanation note on the booking stays (it is history); add a staff note saying the correction was undone.
--   * the visit's field-jobs row is removed, not moved back to Dec 9 (a past day; nothing runs from it any more).
--
-- STEP 1 (read only): check. Expect exactly ONE visit on 2026-12-03, and the booking on 2026-12-03 14:30.
SELECT b.id AS bookingId, b.requestedLocalDate, b.requestedLocalTime, j.id AS jobId, j.jobDate, j.serviceDateTime, j.bookingStatus
FROM bookings b JOIN leadflow_jobs j ON j.bookingId = b.id
WHERE b.publicBookingNumber = 'MIB-D109A39F9040' AND j.jobDate IN ('2026-12-03', '2026-12-09');

-- STEP 2: the undo, in one transaction.
SET @booking := (SELECT id FROM bookings WHERE publicBookingNumber = 'MIB-D109A39F9040');
SET @job := (SELECT id FROM leadflow_jobs WHERE bookingId = @booking AND jobDate = '2026-12-03');
START TRANSACTION;
UPDATE leadflow_jobs SET jobDate = '2026-12-09', serviceDateTime = '2026-12-09T17:30:00.000Z', updatedAt = NOW()
  WHERE id = @job AND jobDate = '2026-12-03';
UPDATE bookings SET requestedLocalDate = '2026-12-09', requestedLocalTime = '12:30', requestedStartAt = 1796837400000, updatedAt = NOW()
  WHERE id = @booking AND requestedLocalDate = '2026-12-03' AND requestedLocalTime = '14:30';
DELETE FROM cleaner_portal_job_progress WHERE leadflowJobId = @job AND jobStatus = 'completed';
DELETE FROM cleaner_jobs WHERE bookingId = -@job;
DELETE cj FROM completed_jobs cj JOIN completed_job_batches cb ON cb.id = cj.batchId
  WHERE cb.filename = 'leadflow-visits-2026-12-03' AND cj.jobDate = '2026-12-03'
    AND cj.name = (SELECT customerName FROM leadflow_jobs WHERE id = @job);
DELETE FROM completed_job_batches WHERE filename = 'leadflow-visits-2026-12-03'
  AND NOT EXISTS (SELECT 1 FROM completed_jobs WHERE completed_jobs.batchId = completed_job_batches.id);
COMMIT;
