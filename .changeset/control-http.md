---
'humagent': patch
---

An agent can wait again after it cancels a request. The control server returns a generic error for unexpected failures.
The server accepts JSON media types regardless of case and enforces its 256 KiB limit on streamed requests.
Public control routes list their allowed methods when they return HTTP 405.
