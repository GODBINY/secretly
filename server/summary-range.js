const { randomUUID } = require('crypto');
const { isConversation } = require('../client/summary-policy');

function prepareRoom(room) {
  room.summaryReads ||= new Map();
  room.summaryReplies ||= new Map();
  room.summarySnapshots ||= new Map();
  room.nextSequence ||= 0;
  for (const message of room.messages) {
    if (!Number.isSafeInteger(message.sequence)) message.sequence = ++room.nextSequence;
    room.nextSequence = Math.max(room.nextSequence, message.sequence);
    if (isConversation(message)) room.summaryReplies.set(message.userId,
      Math.max(room.summaryReplies.get(message.userId) || 0, message.sequence));
  }
}

function recordRead(room, userId, message) {
  prepareRoom(room);
  if (message) room.summaryReads.set(userId, Math.max(room.summaryReads.get(userId) || 0, message.sequence));
}

function snapshotRange(room, userId, resumeId) {
  prepareRoom(room);
  const previous = room.summarySnapshots.get(userId);
  const reply = room.summaryReplies.get(userId);
  if (resumeId && previous?.id === resumeId) {
    previous.after = reply ?? 0;
    previous.source = reply != null ? 'reply' : 'available';
    return previous;
  }
  const range = { id: randomUUID(), userId, after: reply ?? 0, source: reply != null ? 'reply' : 'available' };
  room.summarySnapshots.set(userId, range);
  return range;
}

function selectRange(room, range) {
  prepareRoom(room);
  const after = room.summaryReplies.get(range.userId) ?? range.after;
  return room.messages.filter(message => message.sequence > after && isConversation(message) && message.userId !== range.userId);
}

module.exports = { prepareRoom, recordRead, snapshotRange, selectRange };
