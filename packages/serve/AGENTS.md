# @carbon/serve

- Behind a proxy that ends TLS the site URL is required, or React Router refuses every submit. Never trust `X-Forwarded-*` for the origin.
- `KEEP_ALIVE_MS` stays above the load balancer's idle timeout.
- Never compress per request, send an error's message to the caller, or read a file in a request except through `reply.sendFile`. Keep a request from a React Router route with a route in front of the catch-all, not a path check.
- Relative imports carry file extensions, and it imports no workspace package: it runs without a build.
