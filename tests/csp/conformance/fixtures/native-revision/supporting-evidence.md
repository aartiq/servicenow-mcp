---
csp_spec: 0.19.0
id: craft_4z3gq4mysx9j79mr9dby5grfgq
name: retry-helper
description: Bound retries
kinds: [procedure]
applicability_contexts: [Transient failures]
evidence:
  - summary: Validation
    references:
      - type: file
        value: skills/helper.skill
      - type: url
        value: https://ci.example.com/runs/123
provenance:
  - action: created
    at: '2026-09-21T13:07:00.000Z'
    by: github.com/alice
    environment:
      csp.client.name: sdk
      csp.client.version: 0.1.0
---
Retry carefully.
