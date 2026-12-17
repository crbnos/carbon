-- A request the floor no longer needs (a duplicate, asked by mistake) is
-- dismissed rather than resolved, so reports tell the two apart. It moves no
-- stock. As with a dismissed purchase requisition, "updatedBy" and "updatedAt"
-- record who dismissed it and when; "resolvedAt" stays for Resolved only.
ALTER TYPE "materialRequestStatus" ADD VALUE IF NOT EXISTS 'Dismissed';
