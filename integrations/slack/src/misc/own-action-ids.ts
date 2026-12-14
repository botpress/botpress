/**
 * The `action_id`s of the buttons and menus this integration renders. A click on one of them replaces the message
 * with the choice. A click on any other button, for example one a bot posted through the `callApi` action, leaves the
 * message as it is, so whoever posted it can update it.
 */
export const DROPDOWN_ACTION_ID = 'option_selected'
export const CARD_POSTBACK_ACTION_ID = 'postback'
export const CARD_SAY_ACTION_ID = 'say'
const QUICK_REPLY_ACTION_ID_PREFIX = 'quick_reply_'
const QUICK_REPLY_ACTION_ID = /^quick_reply_\d+$/

export const quickReplyActionId = (index: number) => `${QUICK_REPLY_ACTION_ID_PREFIX}${index}`

export const isOwnActionId = (actionId: string | undefined): boolean =>
  actionId === DROPDOWN_ACTION_ID ||
  actionId === CARD_POSTBACK_ACTION_ID ||
  actionId === CARD_SAY_ACTION_ID ||
  (actionId !== undefined && QUICK_REPLY_ACTION_ID.test(actionId))
