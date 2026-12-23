function isConversation(message) {
  return typeof message.userId === 'string' && message.userId.length > 0 &&
    typeof message.text === 'string' && !message.system && !message.isSystem &&
    (!message.type || ['message', 'chat', 'text'].includes(message.type));
}

function canSummarize(messages, userId) {
  return messages.some(message => isConversation(message) && message.userId !== userId);
}

module.exports = { canSummarize, isConversation };
