-- Enum values the method editor uses. Their own migration: a new enum value
-- cannot be used in the transaction that adds it, and method-editor-and-rework names them.

ALTER TYPE "approvalDocumentType" ADD VALUE IF NOT EXISTS 'methodChangeRequest';
ALTER TYPE "approvalDocumentType" ADD VALUE IF NOT EXISTS 'methodRelease';
ALTER TYPE "correctionReturnTo" ADD VALUE IF NOT EXISTS 'Earlier Operation';
