---
name: servicenow-price-book-change
description: Change prices on a ServiceNow CPQ price list (price book) without leaving knock-on records stale. Discover how pricing is stored on this instance, preview every price list line and every record that references them, agree which dependent tables change, apply with a rollback list, and verify. Use when the user asks to raise, lower or set prices on a price list or price book.
license: Elastic-2.0
compatibility: Needs the NowAIKit MCP server (nowaikit 5.3 or later) and CPQ / Sales and Order Management pricing on the instance
---

# ServiceNow price book change

## Workflow

1. **Model.** `cpq_pricing_model` finds the price list and line tables, the price field, and every table that references a price list line. If it says `not_installed`, stop. If the user's build uses other tables, pass the overrides it describes.
2. **Preview.** `cpq_preview_price_change` with the price list and the adjustment (`percent`, `amount` or `set`). Show the line count, sample old and new prices, and each knock-on table with its record count.
3. **Agree dependents.** For each knock-on table with records, ask the user whether it changes with the same rule and which price field. Preview again with those `dependents`.
4. **Apply.** Only with the user's go-ahead and `WRITE_ENABLED=true`: `cpq_apply_price_change` with the same arguments and `confirm: true`. Keep the returned rollback list and offer it as a file. Update sets do not capture price records.
5. **Verify.** `cpq_get_price_list`, then re-run the preview to confirm what is left on old values is intended.

## Rules
- Never apply without a preview of the same arguments in this conversation.
- If the apply result is partial, stop and report the failing record, and offer to reverse the applied ones from the rollback list.
