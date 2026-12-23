// This controller holds range data and UI state, never a restored access token.
function createSummaryUI({ document, device, context, canSummarize }) {
  let range = null;
  let messages = new Map();
  let version = 0;
  let pending = false;
  const el = id => document.getElementById(id);
  const targets = () => range ? [...messages.values()].filter(m => m.sequence > range.after) : [];
  function update() { el('summarizeConversationBtn').hidden = context().type !== 'chat' || !canSummarize(targets(), context().userId); }
  function reset() {
    version++;
    pending = false;
    el('requestConversationSummaryBtn').disabled = false;
    el('summaryAccessToken').value = '';
    el('summaryTokenForm').hidden = true;
    el('conversationSummaryText').textContent = '';
    el('conversationSummaryStatus').textContent = '';
    el('conversationSummaryPanel').hidden = true;
    update();
  }
  async function request() {
    if (pending) return;
    const status = el('conversationSummaryStatus');
    const form = el('summaryTokenForm');
    el('conversationSummaryPanel').hidden = false;
    if (!targets().length) { status.textContent = '기준점 이후 요약할 대화가 없습니다.'; return; }
    if (!canSummarize(targets(), context().userId)) { status.textContent = '마지막 답장 이후 상대 대화가 없습니다.'; return; }
    const current = context();
    if (!current.socket?.connected) { status.textContent = '서버에 연결한 후 다시 시도하세요.'; return; }
    const identity = { server: current.server, userId: current.userId };
    const requestVersion = version;
    const rangeId = range.id;
    const valid = () => requestVersion === version && current.roomId === context().roomId;
    pending = true;
    el('requestConversationSummaryBtn').disabled = true;
    let note = '';
    try {
      const input = el('summaryAccessToken');
      if (!form.hidden && input.value.trim()) {
        const token = input.value.trim();
        input.value = '';
        const saved = await device({ action: 'store', ...identity, token });
        if (!valid()) return;
        if (!saved.ok) throw new Error(saved.code);
        form.hidden = true;
      }
      const saved = await device({ action: 'status', ...identity });
      if (!valid()) return;
      if (!saved.hasToken) {
        form.hidden = false;
        status.textContent = '서버 운영자에게 받은 개인 접속 토큰을 입력하세요.';
        input.focus();
        return;
      }
      if (!saved.persistent) note = ' 보안 저장을 사용할 수 없어 앱 종료까지만 토큰을 기억합니다.';
      el('conversationSummaryText').textContent = '';
      status.textContent = '대화를 요약하고 있습니다…' + note;
      const response = await device({ action: 'request', ...identity, roomId: current.roomId, rangeId, socketId: current.socket.id });
      if (!valid()) return;
      if (!response?.ok) throw new Error(response?.code || 'PROVIDER_ERROR');
      el('conversationSummaryText').textContent = response.text;
      const label = range.source === 'reply' ? '마지막 내 답장 이후' : '남아 있는 상대 대화';
      status.textContent = `${label} ${response.count}개${response.truncated ? ' (최근 일부)' : ''} · 나에게만 표시` + note;
    } catch (error) {
      if (!valid()) return;
      const errors = {
        AUTH_REQUIRED: '토큰이 올바르지 않거나 만료되었습니다. 새 토큰을 입력하세요.',
        NOT_CONFIGURED: '서버 요약 설정을 확인하세요.',
        NO_MESSAGES: '기준점 이후 요약할 대화가 없습니다.',
        RANGE_CHANGED: '방에 다시 들어온 후 요약하세요.',
        ACCESS_DENIED: '현재 참여 중인 방에서 다시 시도하세요.',
        RATE_LIMIT: '잠시 후 다시 요약하세요.', BUSY: '요약 중입니다. 잠시 후 다시 시도하세요.',
        TIMEOUT: '응답이 늦습니다. 잠시 후 다시 시도하세요.'
      };
      status.textContent = errors[error.message] || '요약에 실패했습니다. 잠시 후 다시 시도하세요.';
      if (error.message === 'AUTH_REQUIRED') form.hidden = false;
    } finally {
      if (valid()) { pending = false; el('requestConversationSummaryBtn').disabled = false; }
    }
  }
  function initialize() {
    el('summarizeConversationBtn').addEventListener('click', request);
    el('requestConversationSummaryBtn').addEventListener('click', request);
    el('summaryTokenForm').addEventListener('submit', event => { event.preventDefault(); request(); });
    el('closeConversationSummaryBtn').addEventListener('click', reset);
    el('replaceSummaryTokenBtn').addEventListener('click', () => {
      reset();
      el('conversationSummaryPanel').hidden = false;
      el('summaryTokenForm').hidden = false;
      el('conversationSummaryStatus').textContent = '새 토큰을 입력하면 기존 토큰을 교체합니다.';
      el('summaryAccessToken').focus();
    });
    el('deleteSummaryTokenBtn').addEventListener('click', async () => {
      reset();
      const current = context();
      const requestVersion = version;
      const response = await device({ action: 'delete', server: current.server, userId: current.userId }).catch(() => ({ ok: false }));
      if (requestVersion !== version) return;
      el('conversationSummaryPanel').hidden = false;
      el('conversationSummaryStatus').textContent = response.ok ? '이 기기의 토큰을 삭제했습니다.' : '토큰을 삭제하지 못했습니다. 다시 시도하세요.';
    });
    update();
  }
  return {
    initialize, request, reset, update,
    rangeId: () => range?.id,
    enter(data) {
      range = data.summaryRange ? { ...data.summaryRange } : null;
      messages = new Map((data.messages || []).map(m => [m.id, m]));
      if (range) for (const message of messages.values()) {
        if (message.userId === context().userId && canSummarize([message]) && message.sequence > range.after) {
          range.after = message.sequence;
          range.source = 'reply';
        }
      }
      reset();
    },
    add(message) {
      messages.set(message.id, message);
      while (messages.size > 100) messages.delete(messages.keys().next().value);
      if (range && message.userId === context().userId && canSummarize([message])) {
        range.after = Math.max(range.after, message.sequence);
        range.source = 'reply';
        reset();
      } else update();
    },
    remove(id) { messages.delete(id); reset(); },
    clear() { messages.clear(); reset(); }
  };
}
module.exports = { createSummaryUI };
