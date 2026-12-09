# Research: one minimum charge for outside processing lines on one order

Date: 2026-12-09
Used by: `.ai/specs/2026-12-09-outside-processing-shared-minimum.md`

The findings below come from web search summaries. Nobody opened the pages to confirm each claim. Treat each line as a lead, not as a verified product fact.

## Findings

| Product | What it does | Fit |
|---|---|---|
| Exact for Manufacturing | Keeps the minimum charge on the routing. Older versions needed a manual minimum on the purchase order. A newer version applies the minimum on the subcontract order automatically. | The minimum belongs to the order, not to each job. |
| Computer Insights (Business Edge), Master PPO | Prices a process per pound with a minimum line charge. The Master PPO spreads the minimum across the orders for the same process, in proportion. | Closest match. One minimum per process, spread in proportion. |
| Oracle E-Business Suite, outside processing | One order line can charge several jobs through several distributions. Partial receipts need a quantity per job. Purchasing does not split them. | One line for many jobs. Carbon keeps one line per job instead. |
| Epicor (user forum) | Suppliers charge per release. One workaround batches the common operation into one job, then splits the cost back to each job. A second thread prices the operation with a part that holds a flat minimum. | Users work around the gap by hand. |
| Cetec ERP | Lets one purchase order serve several jobs, so the buyer sends one order to the supplier. | Combining jobs on one order is a known need. |
| Infor CloudSuite Industrial | Creates one order line per outside job transaction. | Same shape as Carbon today. |

## What the spec takes from this

1. The minimum belongs to the order for a process, not to each job.
2. The spread across jobs is in proportion to each job's amount.
3. Each job keeps its own line, so job cost needs no split at receipt.

## Sources

- https://www.exact.com/blog/product-news/exact-for-manufacturing-ease-of-use-minimum-charges-for-subcontractors
- https://intercom.help/computer-insights-inc/en/articles/5301897-master-ppo
- https://docs.oracle.com/cd/A60725_05/html/comnls/us/po/osp10.htm
- https://epiusers.help/t/setup-multiple-jobs-on-a-po-for-outside-service-without-multiple-releases/98552
- https://www.epiusers.help/t/subcontract-operation-price-list/76284
- https://cetecerp.com/blog/allocating-one-purchase-order-across-multiple-manufacturing-jobs/
- https://docs.infor.com/csi/9.01.x/en-us/csbiolh/lsm1454144441784.html
