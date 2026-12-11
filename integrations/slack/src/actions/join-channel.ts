import { wrapActionAndInjectSlackClient } from './action-wrapper'

export const joinChannel = wrapActionAndInjectSlackClient(
  { actionName: 'joinChannel', errorMessage: 'Failed to join channel' },
  async ({ slackClient }, { channelId }) => await slackClient.joinChannel({ channelId })
)
