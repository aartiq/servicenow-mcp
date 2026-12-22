/** The ServiceNow client for one HTTP request: the delegated user's when the request carries one, else the configured instance's. */
import type { ServiceNowClient } from './client.js';
import { instanceManager } from './instances.js';
import { ServiceNowError } from '../utils/errors.js';
import { getDelegatedAuth, strictDelegationViolation } from '../utils/request-context.js';

export function requestClient(instance?: string): ServiceNowClient {
  if (strictDelegationViolation('request') === 'DELEGATION_REQUIRED') {
    throw new ServiceNowError('Delegation required: strict delegated-auth mode is on and this request carries no delegated token.', 'DELEGATION_REQUIRED');
  }
  const delegated = getDelegatedAuth();
  if (!delegated?.bearerToken) return instanceManager.getClient(instance);
  return instanceManager.getClient().withUser({ bearerToken: delegated.bearerToken, instanceUrl: delegated.instanceUrl });
}
