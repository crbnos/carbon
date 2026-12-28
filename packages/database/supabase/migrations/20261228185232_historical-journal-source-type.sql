-- Imported comparative periods must stay out of external posting sync.
ALTER TYPE "journalEntrySourceType" ADD VALUE IF NOT EXISTS 'Historical';
