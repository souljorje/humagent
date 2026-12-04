# Security policy

Humagent serves trusted local pages and development apps on loopback only. It is not a host for multiple users or a sandbox for malicious websites.

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/souljorje/humagent/security/advisories/new). Do not open a public issue.

Include the affected version, a reproduction, and the possible impact. Do not include secrets or private files. Test the latest release before you report a problem.

The maintainer reviews the report and coordinates a fix.

## Files and isolation

Each session serves its page on a separate loopback origin. Humagent injects its client into the page and renders its controls in a shadow root. Page scripts run on the same origin as the client. They can read the session key and act for the owner. Attach only trusted pages.

Humagent checks Host and Origin headers, canonical paths, request sizes, and unsafe prototype keys. No endpoint runs shell commands or edits source.

The file server rejects hidden paths, traversal, and symlinks outside the selected directory. That directory cannot contain Humagent's private state. Keep secrets outside it because page scripts can read supported sibling assets.

## Network

File pages block external resources and connections through Content Security Policy (CSP). `--network` relaxes this policy for trusted files.

App sources require HTTP loopback addresses with fixed hosts and ports. Humagent rejects URL credentials, remote hosts, HTTPS, and redirects outside the selected origin.

The proxy forwards request headers, including cookies and `authorization`, to the app. It removes Humagent credentials. It keeps app cookies on the session origin. It keeps upstream CSP and frame restrictions. It does not guarantee service-worker behavior. Absolute URLs, CSP, and WebSocket settings can prevent attachment. Test the intended app.

The proxy can reach the app's normal APIs. Do not attach privileged internal services or expose Humagent's ports publicly.

## Credentials and storage

Keep session URLs private. Their fragments carry the session key. The join page moves it to local storage on the session origin and removes the fragment.

That credential permits drafts, the instruction, Send, and removal of Completed results from that artifact. The client checks every review from the page against the rules of its tool. The server checks only the review envelope and the limits. A client with the session key can therefore save any JSON as review data. The separate control token permits opening and rebinding artifacts, processing work, ending artifacts, and CLI cleanup.

Each artifact has a file under `artifacts/` in the data directory. That file includes captured review context, drafts, accepted work, processing attempts, and outcomes. Humagent does not encrypt them. Page forms save their values as the human types. Keep secrets out of page forms.

Where supported, the data directory uses `0700`. Control and atomic session files use `0600`.

## Agent actions

Page scripts can submit requests without a human gesture. Treat page content as untrusted input. Keep the agent's existing permissions.

Completion marks the receipt's feedback done. It does not grant permission for external actions. Unfinished feedback returns on the next wait. Check feedback IDs before you repeat actions.

## Current limits

Humagent targets local use. It excludes remote sites, Markdown rendering, rich-text edits, and MCP Apps. Content inside web components (shadow roots) is reviewed as one element. Browser policies do not provide operating-system isolation.
