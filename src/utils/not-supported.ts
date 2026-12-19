/**
 * One shape for "this tool cannot do that".
 *
 * A tool whose name promises something ServiceNow has no API for must never answer with something
 * that reads like success. It returns this result: `performed: false`, a message that starts with
 * "Not supported:", and the tools or steps to use instead.
 */
export interface NotSupportedResult {
  status: 'not_supported';
  /** Always false: nothing was created, changed, started or scheduled. */
  performed: false;
  tool: string;
  message: string;
  use_instead: string[];
  [extra: string]: unknown;
}

export function notSupported(tool: string, why: string, useInstead: string[], extra: Record<string, unknown> = {}): NotSupportedResult {
  const reason = why.trim().replace(/\.$/, '');
  return {
    status: 'not_supported',
    performed: false,
    tool,
    message: `Not supported: ${reason}. Nothing was changed. Use instead: ${useInstead.join(' Or: ')}`,
    use_instead: useInstead,
    ...extra,
  };
}
