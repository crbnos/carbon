# Certification Documents

Supplier certificates and the certification lineage behind a part, Certificates of Conformance (AS9163) issued with a shipment, compliance statements they print, and AS9102 First Article Inspections made at job release.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/quality/first-article-generation.test.ts integration/production/job-release-readiness.test.ts
# Which parts need a first article, and when one is due
cd packages/database && pnpm exec vitest list src/first-article.test.ts
# Lineage, Form 3 rows and the certificate's lines, beside the code
cd apps/erp && pnpm exec vitest list app/modules/quality/quality.certification-lineage.test.ts app/modules/quality/quality.first-article-rows.test.ts app/modules/inventory/inventory.certificate-of-conformance.test.ts
# The two PDFs
cd packages/documents && pnpm exec vitest list src/pdf/CertificateOfConformancePDF.test.ts src/pdf/FirstArticleInspectionPDF.test.ts
```

## Rules no test proves yet

- A certificate names one receipt line or one job operation (`certificate_one_target`, `certificateValidator`).
- A shipment's Certificate of Conformance is issued once per revision; a re-issue keeps its number and raises the revision (`issueCertificateOfConformance`).
- A First Article report moves Draft → Verified → Approved, and back to Draft only from Verified (`firstArticleInspectionStatus`); an Approved report is final.
- An approved report serves the PDF stored at approval, not a new render. A report whose lot Failed is never approved.
- Auto-issue after a shipment or invoice post never fails the post; every failure goes into the flash.
- A Start that moves a Draft or Planned job In Progress creates its first article lots (`onJobReleased`, `@carbon/lib/production/event-writes`).

## Where to start reading

- Which parts need one: `resolveFirstArticleNeeds` (`packages/database/src/first-article.ts`). The release blocker (`getJobReleaseReadiness` → `firstArticlesWithoutPlan`), the generator and the job header all ask it, so they cannot disagree.
- Lots made at release: `afterJobsReleased` (`quality.service.ts`), which `releaseCheckedJobs` calls on every release path; the generator is `createFirstArticleInspections` (`@carbon/database/quality`).
- The report: `verifyFirstArticleInspection`, `reopenFirstArticleInspection`, `approveFirstArticleInspection` (`quality.service.ts`); Form 3 rows: `buildForm3Rows` (`quality.utils.ts`), shared by the page and the PDF.
- The lineage: `getCertificationLineage` (`quality.service.ts`), with its pure half in `quality.utils.ts` (`findReceivedRoots`, `dedupeLineageRows`).
- The certificate: `issueCertificateOfConformance` and `autoIssueCertificatesOfConformance` (`inventory/certificateOfConformance.pdf.tsx`), its lines from `inventory.utils.ts` (`buildConformityDetails`).
- Shipping an unapproved part: `shipmentFirstArticleWarnings` (`inventory.service.ts`), a built-in warn on the shipment post and the direct sales invoice post.

## Domain terms

- Certification lineage — the received lots, and their supplier certificates, behind a shipped or consumed part. A missing certificate is a row, not a gap.
- First Article lot — an inspection lot with `sourceDocument = 'First Article'` for one job make method: one unit, every characteristic at n = 1, Accept or Reject only. Its `firstArticleInspection` row holds Form 1 and the signatures; `firstArticleInspectionProduct` is Form 2.
- Required — the company switch, the customer's `requiresFirstArticle`, or a First Article plan slot on the part.
- Due — the part has no approved report (`New Part`), or its last job was more than two years ago (`Production Lapse`).
- Covered elsewhere — an open report for the part on another job; this job gets none, and its header names that report.
- Blocked — required and due with no plan: the release refuses the job.

## Never

- Read the lineage RPCs by their names. `get_direct_descendants_of_tracked_entities_strict` returns what a part was made FROM; walk it toward the received lots.
- Count Draft or Archived plan versions as plans: each version is its own row, so a plan with two versions would read as two plans.
- Write a report's status without `firstArticleInspectionStatus.from(to)`.

## How it connects

- inspections — a First Article lot is decided by the inspection engine; see `apps/erp/app/modules/quality/docs/inspection-system.md`.
- production — release refuses a job a part blocks; see `apps/erp/app/modules/production/AGENTS.md`.
- inventory — certificates attach to receipt lines; the certificate is issued with a shipment.
- documents — the certificate is a document template (`certificateOfConformance`); the report is not templated.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/database
```

## Design records

- `.ai/specs/2026-09-25-cofc-fai-reports.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/quality-certification-documents.md`, which loads for those files and points here.
