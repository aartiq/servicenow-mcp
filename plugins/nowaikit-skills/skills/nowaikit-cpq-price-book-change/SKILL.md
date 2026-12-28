---
name: nowaikit-cpq-price-book-change
description: "Price Book Change. Change prices on a CPQ price list safely: discover the pricing tables on this instance, preview every line and every knock-on record, agree which dependent tables change, apply with a rollback list, then verify. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Price Book Change

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **price_list**: Price list name or sys_id
- **change**: The change, for example a 5 percent increase or an exact new price

## NowAIKit tools this skill uses

cpq_pricing_model, cpq_list_price_lists, cpq_get_price_list, cpq_preview_price_change, cpq_apply_price_change, query_records

## Instructions

**Price list:** [price_list], **Change:** [change]

A price list change in ServiceNow CPQ touches more than the price list lines. Records that point at those lines (derived price lines, price adjustments, lines on active quotes and similar) are not always updated by the platform, and a missed one leaves quotes and orders priced from the old book. Follow these steps in order and do not skip the preview.

## 1. Learn the data model on this instance

1. Call cpq_pricing_model. If it answers that CPQ is not active on this instance, stop and say so. Do not guess table names.
2. Note the line table, the price field it uses, and the knock-on references it lists.

## 2. Preview

3. Call cpq_preview_price_change for [price_list] with the adjustment [change], given as a percentage, an amount up or down, or an exact new price. Narrow with product_offering or line_query if the user asked for part of the list. Prices are shown and changed in the price list's own currency (the preview gives it); any price in another currency, or with no currency, is left alone and listed with a note.
4. Show the user: how many lines change, a sample of old and new prices, and every knock-on table with its record count.
5. For each knock-on table with records, ask whether it should change with the same rule, and which price field. Use query_records on that table if you need to see what the field holds. Do not decide this for the user.
6. Preview again with the agreed dependents so the user sees the full list of records and values.

## 3. Apply (needs writes turned on for the connection, and the user's explicit go-ahead)

7. Call cpq_apply_price_change with exactly the values that were previewed, and confirm it.
8. Keep the returned rollback list in the conversation and offer to save it for the user. Price records are data, so update sets do not capture them: the rollback list is the way back.
9. If the result is partial, stop, report which record failed and why, and offer to reverse the applied records from the rollback list.

## 4. Verify

10. Call cpq_get_price_list and check the new prices. Re-run the preview with the same values. Knock-on tables you chose not to change should be named in the summary as still holding old values, if that is intended.
11. Summarise: lines changed, dependent records changed, knock-on tables left alone and why.

Write in plain British English. Quote only numbers from the tool results.

Change prices on [price_list] by applying [change].
