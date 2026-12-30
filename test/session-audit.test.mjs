import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionAuditTracker } from '../public/js/utils/session-audit.js';

test('SessionAuditTracker hides pre-existing room history after reload/rejoin and shows new events', () => {
  const tracker = new SessionAuditTracker();
  const oldLog = [
    { timestamp: 1700000004000, severity: 'INFO', message: 'sus carregou Pokémon FireRed v1.0.' },
    { timestamp: 1700000003000, severity: 'INFO', message: 'sus carregou Pokémon FireRed v1.0.' },
    { timestamp: 1700000001000, severity: 'INFO', message: 'sus entrou na sala.' }
  ];

  // Rejoin / F5: não deve exibir eventos antigos de sessões passadas
  const initial = tracker.filterForRoom('FRD-1234', oldLog, { includeInitial: false });
  assert.deepEqual(initial, []);

  // Novo evento durante esta sessão deve aparecer imediatamente
  const updatedLog = [
    { timestamp: 1700000099000, severity: 'LINK', message: 'sus conquistou a 1ª Insígnia!' },
    ...oldLog
  ];
  const afterEvent = tracker.filterForRoom('FRD-1234', updatedLog);
  assert.equal(afterEvent.length, 1);
  assert.equal(afterEvent[0].message, 'sus conquistou a 1ª Insígnia!');
});

test('SessionAuditTracker keeps initial events for a freshly created room in the current session', () => {
  const tracker = new SessionAuditTracker();
  const freshLog = [{ timestamp: 1700000010000, severity: 'INFO', message: 'sus entrou na sala.' }];

  const visible = tracker.filterForRoom('FRD-NEW', freshLog, { includeInitial: true });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].message, 'sus entrou na sala.');
});

test('SessionAuditTracker keeps fresh manual join message while hiding older history from room', () => {
  const tracker = new SessionAuditTracker();
  const roomLog = [
    { timestamp: 1700000050000, severity: 'INFO', message: 'amigo entrou na sala.' },
    { timestamp: 1700000002000, severity: 'INFO', message: 'sus carregou Pokémon FireRed v1.0.' },
    { timestamp: 1700000001000, severity: 'INFO', message: 'sus entrou na sala.' }
  ];

  const visible = tracker.filterForRoom('FRD-JOIN', roomLog, {
    includeInitial: false,
    keepFreshJoinForName: 'amigo'
  });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].message, 'amigo entrou na sala.');
});

test('SessionAuditTracker resets baseline cleanly when switching to a different room', () => {
  const tracker = new SessionAuditTracker();
  const roomALog = [{ timestamp: 1000, severity: 'INFO', message: 'a' }];
  tracker.filterForRoom('ROOM-A', roomALog, { includeInitial: true });

  const roomBLog = [
    { timestamp: 2000, severity: 'INFO', message: 'old B event 2' },
    { timestamp: 1500, severity: 'INFO', message: 'old B event 1' }
  ];
  const visibleB = tracker.filterForRoom('ROOM-B', roomBLog, { includeInitial: false });
  assert.deepEqual(visibleB, []);

  const nextB = [
    { timestamp: 3000, severity: 'INFO', message: 'new B event' },
    ...roomBLog
  ];
  const visibleB2 = tracker.filterForRoom('ROOM-B', nextB);
  assert.equal(visibleB2.length, 1);
  assert.equal(visibleB2[0].message, 'new B event');
});
