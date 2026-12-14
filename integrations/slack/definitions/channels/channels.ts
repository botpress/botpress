import * as sdk from '@botpress/sdk'
import { textSchema } from './text-input-schema'

const messages = {
  ...sdk.messages.defaults,
  text: {
    schema: textSchema,
  },
  bloc: sdk.messages.markdownBloc,
} as const satisfies sdk.ChannelDefinition['messages']

const conversationTags = {
  id: {
    title: 'ID',
    description: 'The Slack ID of the conversation',
  },
  title: {
    title: 'Title',
    description: 'The title of the conversation',
  },
} as const satisfies Record<string, Required<sdk.TagDefinition>>

const messageTags = {
  ts: {
    title: 'Timestamp',
    description: 'The timestamp of the message',
  },
  userId: {
    title: 'User ID',
    description: 'The Slack ID of the user who sent the message',
  },
  channelId: {
    title: 'Channel ID',
    description: 'The Slack ID of the channel where the message was sent',
  },
  mentionsBot: {
    title: 'Mentions Bot?',
    description: 'Whether the message mentions the Slack App bot',
  },
  forkedToThread: {
    title: 'Forked to Thread?',
    description: 'Whether the message created a thread',
  },
  actionId: {
    title: 'Action ID',
    description:
      'For a click on a button or menu, or text sent from a field in a message: the action_id of that element',
  },
  actionTs: {
    title: 'Action Timestamp',
    description:
      'For a click on a button or menu, or text sent from a field in a message: the Slack timestamp of that action, which is different for every click',
  },
} as const satisfies Record<string, Required<sdk.TagDefinition>>

export const channels = {
  channel: {
    title: 'Channel',
    description: 'A general channel',
    messages,
    message: { tags: messageTags },
    conversation: {
      tags: { ...conversationTags },
    },
  },

  dm: {
    title: 'Direct Message',
    description: 'A direct message channel',
    messages,
    message: { tags: messageTags },
    conversation: {
      tags: { ...conversationTags },
    },
  },

  thread: {
    title: 'Thread',
    description: 'A thread inside a channel',
    messages,
    message: { tags: messageTags },
    conversation: {
      tags: {
        ...conversationTags,
        thread: {
          title: 'Thread ID',
          description: 'The Slack ID of the thread',
        },
        isBotReplyThread: {
          title: 'Is Bot Reply Thread?',
          description: 'Whether the thread is a bot reply thread',
        },
      },
    },
  },
} as const satisfies sdk.IntegrationDefinitionProps['channels']
