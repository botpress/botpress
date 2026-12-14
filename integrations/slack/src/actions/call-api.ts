import { wrapActionAndInjectSlackClient } from './action-wrapper'

export const callApi = wrapActionAndInjectSlackClient(
  { actionName: 'callApi', errorMessage: 'Failed to call the Slack API' },
  async ({ slackClient }, { method, params }) => {
    const response = await slackClient.callApi({ method, params: params ?? {} })
    return { response }
  }
)
