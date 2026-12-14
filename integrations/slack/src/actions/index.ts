import { addReaction } from './add-reaction'
import { callApi } from './call-api'
import { findTarget } from './find-target'
import { getChannelsInfo } from './get-channels-info'
import { getOrCreateChannelConversation } from './get-or-create-channel-conversation'
import { getUserProfile } from './get-user-profile'
import { joinChannel } from './join-channel'
import { retrieveMessage } from './retrieve-message'
import { syncMembers } from './sync-members'
import { startTypingIndicator, stopTypingIndicator } from './typing-indicator'
import { updateChannelTopic } from './update-channel-topic'
import type * as bp from '.botpress'

export default {
  addReaction,
  findTarget,
  getChannelsInfo,
  getOrCreateChannelConversation,
  joinChannel,
  retrieveMessage,
  syncMembers,
  updateChannelTopic,
  startTypingIndicator,
  stopTypingIndicator,
  getUserProfile,
  callApi,
} satisfies bp.IntegrationProps['actions']
