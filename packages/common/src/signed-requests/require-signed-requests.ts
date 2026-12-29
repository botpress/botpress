import { serve, type Integration } from '@botpress/sdk'
import { requireSignature } from '@bpinternal/signature-verification'

/**
 * Makes the server of a self-hosted integration answer 401 to every request
 * that Botpress did not sign with one of the secrets in the
 * `BP_SIGNING_SECRETS` environment variable. When the variable is not set,
 * starting the server throws an error.
 */
export const requireSignedRequests = <TIntegration extends Integration<any>>(integration: TIntegration): TIntegration =>
  Object.assign(integration, {
    start: (port?: number) => serve(requireSignature(integration.handler), port),
  })
