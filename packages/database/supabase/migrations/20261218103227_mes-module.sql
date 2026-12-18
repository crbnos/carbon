-- The MES permission module: one View-only page per MES menu entry (access/pages/mes.ts).
-- Alone in its file: Postgres cannot use a new enum value in the transaction that adds it.
ALTER TYPE "module" ADD VALUE IF NOT EXISTS 'Mes';
