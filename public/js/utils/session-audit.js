/**
 * Filtra o histórico da sala para exibir apenas eventos da sessão atual do navegador.
 *
 * Ao entrar ou recarregar uma sala já existente, registra um snapshot das entradas
 * anteriores (multiset por timestamp|severity|message) para ocultá-las sem depender
 * de sincronia de relógio entre cliente e servidor.
 */

export function makeAuditEntryKey(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return `${entry.timestamp ?? ''}|${entry.severity ?? ''}|${entry.message ?? ''}`;
}

export class SessionAuditTracker {
  constructor() {
    this.roomId = null;
    this.baselineCounts = new Map();
    this.initialized = false;
  }

  reset() {
    this.roomId = null;
    this.baselineCounts.clear();
    this.initialized = false;
  }

  /**
   * Sincroniza o estado da sala e retorna somente as entradas pertencentes a esta sessão.
   *
   * @param {string} roomId
   * @param {Array<{timestamp: number, severity: string, message: string}>} auditLog
   * @param {{ includeInitial?: boolean, keepFreshJoinForName?: string }} [options]
   */
  filterForRoom(roomId, auditLog, { includeInitial = false, keepFreshJoinForName = '' } = {}) {
    const entries = Array.isArray(auditLog) ? auditLog : [];
    if (!roomId) {
      this.reset();
      return [];
    }

    if (!this.initialized || this.roomId !== roomId) {
      this.roomId = roomId;
      this.baselineCounts = new Map();
      this.initialized = true;

      if (!includeInitial) {
        const cleanJoinName = String(keepFreshJoinForName || '').trim();
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          if (
            i === 0 &&
            cleanJoinName &&
            typeof entry?.message === 'string' &&
            entry.message.startsWith(`${cleanJoinName} entrou na sala`)
          ) {
            continue;
          }
          const key = makeAuditEntryKey(entry);
          this.baselineCounts.set(key, (this.baselineCounts.get(key) || 0) + 1);
        }
      }
    }

    if (this.baselineCounts.size === 0) {
      return entries.slice();
    }

    const remaining = new Map(this.baselineCounts);
    const keptReversed = [];

    // Percorre do mais antigo para o mais novo (room.auditLog é newest-first)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      const key = makeAuditEntryKey(entry);
      const count = remaining.get(key) || 0;
      if (count > 0) {
        remaining.set(key, count - 1);
      } else {
        keptReversed.push(entry);
      }
    }

    keptReversed.reverse();
    return keptReversed;
  }
}
