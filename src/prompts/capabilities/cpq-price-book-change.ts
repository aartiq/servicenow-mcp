import type { CapabilityDefinition } from '../types.js';

const capability: CapabilityDefinition = {
  name: 'cpq-price-book-change',
  title: 'Price Book Change',
  description:
    'Change prices on a CPQ price list safely: discover the pricing tables on this instance, preview every line and every knock-on record, agree which dependent tables change, apply with a rollback list, then verify',
  category: 'ops',
  arguments: [
    { name: 'price_list', description: 'Price list name or sys_id', required: false },
    { name: 'change', description: 'The change, for example "+5%", "-2" or "=99"', required: false },
  ],
  recommendedTools: ['cpq_pricing_model', 'cpq_list_price_lists', 'cpq_get_price_list', 'cpq_preview_price_change', 'cpq_apply_price_change', 'query_records'],
  buildPrompt(args) {
    const list = args?.price_list ?? 'the price list the user names';
    const change = args?.change ?? 'the change the user asks for';
    const text = [
      '# Capability: Price book change',
      '',
      `**Price list:** ${list}  |  **Change:** ${change}`,
      '',
      'A price list change in ServiceNow CPQ touches more than the price list lines. Records that point at those lines (derived price lines, price adjustments, quote lines on open quotes and similar) are not always updated by the platform, and a missed one leaves quotes and orders priced from the old book. Follow these steps in order and do not skip the preview.',
      '',
      '## 1. Learn the data model on this instance',
      '',
      '1. Call `cpq_pricing_model`. If it answers not_installed, stop and say so. Do not guess table names.',
      '2. Note the line table, the price field it uses, and the knock-on references it lists.',
      '',
      '## 2. Preview',
      '',
      `3. Call \`cpq_preview_price_change\` for ${list} with the adjustment (${change} means percent for "%", amount for a signed number, set for "="). Narrow with product_offering or line_query if the user asked for part of the list. Prices are shown and changed in the price list\'s own currency (the preview gives it); any price in another currency, or with no currency, is left alone and listed with a note.`,
      '4. Show the user: how many lines change, a sample of old and new prices, and every knock-on table with its record count.',
      '5. For each knock-on table with records, ask whether it should change with the same rule, and which price field. Use `query_records` on that table if you need to see what the field holds. Do not decide this for the user.',
      '6. Preview again with the agreed dependents so the user sees the full list of records and values.',
      '',
      '## 3. Apply (needs WRITE_ENABLED and the user\'s explicit go-ahead)',
      '',
      '7. Call `cpq_apply_price_change` with exactly the previewed arguments and confirm=true.',
      '8. Keep the returned rollback list in the conversation and offer it as a file. Price records are data, so update sets do not capture them: the rollback list is the way back.',
      '9. If the result is partial, stop, report which record failed and why, and offer to reverse the applied records from the rollback list.',
      '',
      '## 4. Verify',
      '',
      '10. Call `cpq_get_price_list` and check the new prices. Re-run the preview with the same arguments: knock-on tables you chose not to change should be named in the summary as still holding old values, if that is intended.',
      '11. Summarise: lines changed, dependent records changed, knock-on tables left alone and why.',
      '',
      'Write in plain British English. Quote only numbers from the tool results.',
    ].join('\n');
    return [
      { role: 'assistant', content: { type: 'text', text } },
      { role: 'user', content: { type: 'text', text: `Change prices on ${list}: ${change}.` } },
    ];
  },
};

export default capability;
