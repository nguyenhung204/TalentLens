import { IngressSessionState } from './ingress-session-state';

describe('IngressSessionState', () => {
  it('keys turn-bound buffers as sessionId:turnId and clears only that session', () => {
    const state = new IngressSessionState();
    state.finalCoalesceBySession.set(state.turnKey('s1', 't1'), 'yes');
    state.provisionalEvidenceBySession.set(state.turnKey('s1', 't1'), {
      text: 'yes',
      stableCount: 1,
    } as any);
    state.partialCountBySession.set(state.turnKey('s1', 't1'), 1);
    state.finalCoalesceBySession.set(state.turnKey('s2', 't1'), 'other');

    state.clearTurnBoundState('s1');

    expect(state.finalCoalesceBySession.has('s1:t1')).toBe(false);
    expect(state.provisionalEvidenceBySession.size).toBe(0);
    expect(state.partialCountBySession.size).toBe(0);
    expect(state.finalCoalesceBySession.get('s2:t1')).toBe('other');
  });

  it('beginTurn drops the previous turn buffers and records question/turn/user', () => {
    const state = new IngressSessionState();
    state.beginTurn('s1', 'u1', 'q1', 't1');
    state.finalCoalesceBySession.set('s1:t1', 'yes');

    state.beginTurn('s1', 'u1', 'q2', 't2');

    expect(state.finalCoalesceBySession.size).toBe(0);
    expect(state.listeningQuestionBySession.get('s1')).toBe('q2');
    expect(state.activeTurnId('s1')).toBe('t2');
    expect(state.userBySession.get('s1')).toBe('u1');
    expect(state.isStaleTurn('s1', 't1')).toBe(true);
    expect(state.isStaleTurn('s1', 't2')).toBe(false);
    // Legacy callers without a turn are never stale.
    expect(state.isStaleTurn('s1', '')).toBe(false);
    expect(state.activeTurnId('unknown')).toBe('');
  });

  it('flushCoalesced drains in insertion order, attaches the question only to the active turn and skips blanks', () => {
    const state = new IngressSessionState();
    state.beginTurn('s1', 'u1', 'q2', 't2');
    state.finalCoalesceBySession.set('s1:t1', 'from old turn');
    state.finalCoalesceBySession.set('s1:t2', '  yes I do ');
    state.finalCoalesceBySession.set('s1:', 'legacy without turn');
    state.finalCoalesceBySession.set('s1:t3', '   ');
    state.finalCoalesceBySession.set('s2:t9', 'another session');

    expect(state.flushCoalesced('s1')).toEqual([
      { text: 'from old turn', turnId: 't1', questionId: undefined },
      { text: 'yes I do', turnId: 't2', questionId: 'q2' },
      { text: 'legacy without turn', turnId: undefined, questionId: undefined },
    ]);
    expect(state.flushCoalesced('s1')).toEqual([]);
    expect(state.finalCoalesceBySession.get('s2:t9')).toBe('another session');
  });

  it('forgetSession releases every session-bound map but keeps other sessions', () => {
    const state = new IngressSessionState();
    state.beginTurn('s1', 'u1', 'q1', 't1');
    state.beginTurn('s2', 'u2', 'q1', 't1');
    state.controllers.set('s1', { dispose: jest.fn() } as any);
    state.assembledEmits.set('s1:q1:path', Date.now());
    state.partialCountBySession.set('s1:t1', 3);

    state.forgetSession('s1');

    expect(state.controllers.has('s1')).toBe(false);
    expect(state.listeningQuestionBySession.has('s1')).toBe(false);
    expect(state.listeningTurnBySession.has('s1')).toBe(false);
    expect(state.userBySession.has('s1')).toBe(false);
    expect(state.partialCountBySession.size).toBe(0);
    expect(state.assembledEmits.size).toBe(0);
    expect(state.listeningQuestionBySession.get('s2')).toBe('q1');
  });
});
