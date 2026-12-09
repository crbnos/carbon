# @carbon/printing

## Rules no test proves yet

- The print functions never retry (`retries` is 0 in both). A retried delivery would print the paper twice.
- An automatic job is dropped when the same document was queued automatically in the last 30 seconds.
- A failed automatic print never fails the operation that asked for it.

## Never

- Change a printer route or assignment without clearing the cache.
- Add a source document to the registry, or change how an assignment resolves, without asking.
- Import server code into the root export: the browser loads it.

## Feature guides

- `packages/printing/docs/printing-system.md`: Printing system
