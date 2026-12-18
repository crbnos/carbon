-- A correction can send the unit back to an earlier operation: the job re-runs
-- copies of every operation from that one through the operation whose result
-- triggered it. "Re-inspect" is the same path with the trigger alone.
--
-- Its own migration: a new enum value cannot be used in the transaction that
-- adds it, and the next migration's CHECK names it.

ALTER TYPE "correctionReturnTo" ADD VALUE IF NOT EXISTS 'Earlier Operation';
