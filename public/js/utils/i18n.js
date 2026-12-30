/**
 * Sistema leve de tradução PT-BR / EN para o Soulinker.
 */

export const LANG_STORAGE_KEY = 'sl_lang';

export const TRANSLATIONS = {
  pt: {
    // Topbar
    routesBtn: 'Rotas',
    routesBtnTitle: 'Recolher ou expandir painel de rotas',
    noRoom: 'Sem Sala',
    noGame: 'Nenhum jogo',
    roomBtn: 'Sala',
    panelBtn: 'Painel',
    panelBtnTitle: 'Recolher ou expandir painel lateral',
    online: 'Online',
    offline: 'Offline',
    connecting: 'Conectando...',
    reconnecting: 'Reconectando...',
    langBtnTitle: 'Alternar idioma (Português / English)',

    // Left Panel (Encounters)
    encountersTitle: 'Encontros',
    chooseGamePrompt: 'Escolha um jogo para acompanhar suas rotas',
    tabCurrentRoute: 'Rota Atual',
    tabAllRoutes: 'Todas',
    tabDeadRoutes: 'Mortas',
    searchRoutePlaceholder: 'Buscar rota...',
    statsSummary: '{open} livres · {active} ativas · {dead} mortas',
    teamPrefix: 'Time {team} · ',
    currentLocation: 'Localização Atual',
    statusAvailable: 'Livre',
    statusPartial: 'Aguardando dupla',
    statusLinked: 'Vinculada',
    statusFailed: 'Falhou',
    statusDeadRelease: 'Morta (Release)',
    statusReleased: 'Release feito',
    noEncounterRecorded: 'Nenhum encontro registrado nesta rota.',
    syncedNickname: 'Apelido sincronizado:',
    emptyDeadRoutes: 'Nenhuma rota morta ainda.',
    emptyRoutes: 'Nenhuma rota encontrada.',
    failedLabel: 'Falhou',
    speciesOfRoute: 'Espécies da Rota',
    extractedFromRom: 'Extraído da ROM',

    // Console overlays & toolbar
    loadGbaRomTitle: 'Carregar ROM de Pokémon (.gba)',
    loadGbaRomDesc: 'Carregue sua ROM de Pokémon (.gba) para jogar.',
    loadFireRedCoopDesc: 'Carregue a ROM de Pokémon FireRed (USA) v1.0 (.gba) para jogar.',
    loadEmeraldDesc: 'Carregue a ROM de Pokémon Emerald (USA) (.gba) para jogar.',
    loadNdsRomTitle: 'Carregar ROM de Nintendo DS (.nds)',
    loadNdsRomDesc: 'Carregue sua ROM de Pokémon Black / White 1 ou 2 (.nds) para jogar.',
    selectGbaRomBtn: 'Selecionar ROM .gba',
    selectNdsRomBtn: 'Selecionar ROM .nds',
    controlsBtn: 'Controles',
    controlsBtnTitle: 'Configurar teclas do controle',
    saveMenuBtn: 'Save ▾',
    saveMenuTitle: 'Opções de save e ROM',
    changeRomBtn: '⟳ Trocar ROM',
    importSavBtn: '↑ Importar .sav',
    exportSavBtn: '↓ Exportar .sav',
    eraseSaveBtn: '✕ Apagar save da ROM',
    pauseBtn: 'Pausar',
    resumeBtn: 'Continuar',
    partnerHidden: 'Parceiro: Oculto',
    partnerVisible: 'Parceiro: Visível',
    cachedRomLoadedToast: 'ROM "{name}" restaurada automaticamente.',
    cachedRomRestoring: 'Restaurando ROM salva...',

    // Right sidebar tabs
    rightTabCoop: 'Co-op',
    rightTabTeams: 'Times',
    rightTabItems: 'Itens',
    rightTabStats: 'EV/IV',
    rightTabRules: 'Regras',
    rightTabLog: 'Log',

    // Co-op / Teams panel
    coopDuo: 'Dupla Co-op',
    coopSquad: 'Grupo Co-op',
    teamLabel: 'Time {team}',
    badgesCount: '{count}/8 Insígnias',
    exploring: 'Explorando',
    inBattle: 'Em batalha',
    sameMap: 'No mesmo mapa!',
    noRomLoaded: 'Nenhuma ROM carregada',
    loadRomToSync: 'Carregue sua ROM para sincronizar sua equipe.',
    disconnected: 'Desconectado.',
    waitingRom: 'Aguardando carregar a ROM...',
    waitingParty: 'Aguardando detecção automática da equipe...',
    activeLinks: 'Vínculos Ativos ({count})',
    noLinksYet: 'Nenhum vínculo formado ainda.',
    sharedSaveNotice: 'Jogando no save único compartilhado com o host (controla os slots P2 nas batalhas em dupla).',

    // Rules & History
    rulesHostHint: 'Alterações entram em vigor imediatamente para todos na sala.',
    rulesGuestHint: 'Somente o host pode editar as regras da sala.',
    sessionHistoryEmpty: 'Nenhum evento nesta sessão ainda.',
    itemsEmptyCategory: 'Nenhum recurso nesta categoria para esta área.',
    itemsCurrentMapAuto: 'Mapa Atual (Auto · {name})',
    itemsCurrentMapLoad: 'Mapa Atual (Auto · carregue a ROM)',
    itemsAll: 'Todos',
    itemsGround: 'Chão',
    itemsHidden: 'Ocultos',
    itemsShops: 'Lojas',
    itemsTrades: 'Trocas',
    itemsTutors: 'Tutores',
    itemsServices: 'Serviços',
    itemsFixed: 'Fixos',
    itemsDone: '{done}/{total} feitos',

    // Lobby modal
    lobbyCreateTitle: 'Criar Nova Sala',
    lobbyJoinTitle: 'Entrar em Sala',
    lobbyMyRoomsTitle: 'Minhas Salas',
    lobbyEditTitle: 'Editar Sala',
    lobbyTabCreate: 'Criar Sala',
    lobbyTabJoin: 'Entrar',
    lobbyTabMyRooms: 'Minhas Salas',
    lobbyTabEdit: 'Editar Sala',
    fieldConsole: 'Console',
    fieldYourName: 'Seu Nome',
    fieldGameMode: 'Modo de Jogo',
    fieldGame: 'Jogo',
    fieldYourTeam: 'Seu Time',
    fieldRoomPasswordOpt: 'Senha da Sala (Opcional)',
    fieldRoomPasswordPlaceholder: 'Deixe em branco para sala aberta',
    fieldRoomCode: 'Código da Sala',
    fieldRoomPasswordIfAny: 'Senha da Sala (se tiver)',
    rulesCollapseLabel: 'Regras da Sala (Opcional)',
    randomizerCollapseLabel: 'Randomizer (GBA & Nintendo DS)',
    createHintCode: 'Um código será gerado ao criar a sala.',
    createSubmitBtn: 'Criar Sala e Iniciar',
    joinSubmitBtn: 'Entrar na Sala',
    saveEditBtn: 'Salvar Alterações',

    // Controls modal
    controlsModalTitle: 'Controles do Teclado',
    controlsResetBtn: 'Restaurar Padrão',
    controlsCloseBtn: 'Fechar'
  },
  en: {
    // Topbar
    routesBtn: 'Routes',
    routesBtnTitle: 'Toggle routes sidebar',
    noRoom: 'No Room',
    noGame: 'No game',
    roomBtn: 'Room',
    panelBtn: 'Panel',
    panelBtnTitle: 'Toggle right sidebar',
    online: 'Online',
    offline: 'Offline',
    connecting: 'Connecting...',
    reconnecting: 'Reconnecting...',
    langBtnTitle: 'Switch language (Português / English)',

    // Left Panel (Encounters)
    encountersTitle: 'Encounters',
    chooseGamePrompt: 'Load a game to track your routes',
    tabCurrentRoute: 'Current',
    tabAllRoutes: 'All',
    tabDeadRoutes: 'Dead',
    searchRoutePlaceholder: 'Search route...',
    statsSummary: '{open} open · {active} active · {dead} dead',
    teamPrefix: 'Team {team} · ',
    currentLocation: 'Current Location',
    statusAvailable: 'Open',
    statusPartial: 'Waiting partner',
    statusLinked: 'Linked',
    statusFailed: 'Failed',
    statusDeadRelease: 'Dead (Release)',
    statusReleased: 'Released',
    noEncounterRecorded: 'No encounter recorded on this route.',
    syncedNickname: 'Synced nickname:',
    emptyDeadRoutes: 'No dead routes yet.',
    emptyRoutes: 'No routes found.',
    failedLabel: 'Failed',
    speciesOfRoute: 'Route Encounters',
    extractedFromRom: 'From ROM',

    // Console overlays & toolbar
    loadGbaRomTitle: 'Load Pokémon ROM (.gba)',
    loadGbaRomDesc: 'Load your Pokémon ROM (.gba) to play.',
    loadFireRedCoopDesc: 'Load Pokémon FireRed (USA) v1.0 ROM (.gba) to play.',
    loadEmeraldDesc: 'Load Pokémon Emerald (USA) ROM (.gba) to play.',
    loadNdsRomTitle: 'Load Nintendo DS ROM (.nds)',
    loadNdsRomDesc: 'Load your Pokémon Black / White 1 or 2 ROM (.nds) to play.',
    selectGbaRomBtn: 'Select .gba ROM',
    selectNdsRomBtn: 'Select .nds ROM',
    controlsBtn: 'Controls',
    controlsBtnTitle: 'Configure keyboard controls',
    saveMenuBtn: 'Save ▾',
    saveMenuTitle: 'Save and ROM options',
    changeRomBtn: '⟳ Change ROM',
    importSavBtn: '↑ Import .sav',
    exportSavBtn: '↓ Export .sav',
    eraseSaveBtn: '✕ Erase ROM save',
    pauseBtn: 'Pause',
    resumeBtn: 'Resume',
    partnerHidden: 'Partner: Hidden',
    partnerVisible: 'Partner: Visible',
    cachedRomLoadedToast: 'ROM "{name}" restored automatically.',
    cachedRomRestoring: 'Restoring saved ROM...',

    // Right sidebar tabs
    rightTabCoop: 'Co-op',
    rightTabTeams: 'Teams',
    rightTabItems: 'Items',
    rightTabStats: 'EV/IV',
    rightTabRules: 'Rules',
    rightTabLog: 'Log',

    // Co-op / Teams panel
    coopDuo: 'Co-op Duo',
    coopSquad: 'Co-op Squad',
    teamLabel: 'Team {team}',
    badgesCount: '{count}/8 Badges',
    exploring: 'Exploring',
    inBattle: 'In battle',
    sameMap: 'Same map!',
    noRomLoaded: 'No ROM loaded',
    loadRomToSync: 'Load your ROM to sync your party.',
    disconnected: 'Disconnected.',
    waitingRom: 'Waiting for ROM...',
    waitingParty: 'Waiting for automatic party detection...',
    activeLinks: 'Active Links ({count})',
    noLinksYet: 'No active links yet.',
    sharedSaveNotice: 'Playing on host shared save (controls P2 slots in double battles).',

    // Rules & History
    rulesHostHint: 'Changes apply immediately for everyone in the room.',
    rulesGuestHint: 'Only the host can edit room rules.',
    sessionHistoryEmpty: 'No events in this session yet.',
    itemsEmptyCategory: 'No items in this category for this area.',
    itemsCurrentMapAuto: 'Current Map (Auto · {name})',
    itemsCurrentMapLoad: 'Current Map (Auto · load ROM)',
    itemsAll: 'All',
    itemsGround: 'Ground',
    itemsHidden: 'Hidden',
    itemsShops: 'Shops',
    itemsTrades: 'Trades',
    itemsTutors: 'Tutors',
    itemsServices: 'Services',
    itemsFixed: 'Static',
    itemsDone: '{done}/{total} done',

    // Lobby modal
    lobbyCreateTitle: 'Create New Room',
    lobbyJoinTitle: 'Join Room',
    lobbyMyRoomsTitle: 'My Rooms',
    lobbyEditTitle: 'Edit Room',
    lobbyTabCreate: 'Create Room',
    lobbyTabJoin: 'Join',
    lobbyTabMyRooms: 'My Rooms',
    lobbyTabEdit: 'Edit Room',
    fieldConsole: 'Console',
    fieldYourName: 'Your Name',
    fieldGameMode: 'Game Mode',
    fieldGame: 'Game',
    fieldYourTeam: 'Your Team',
    fieldRoomPasswordOpt: 'Room Password (Optional)',
    fieldRoomPasswordPlaceholder: 'Leave blank for open room',
    fieldRoomCode: 'Room Code',
    fieldRoomPasswordIfAny: 'Room Password (if set)',
    rulesCollapseLabel: 'Room Rules (Optional)',
    randomizerCollapseLabel: 'Randomizer (GBA & Nintendo DS)',
    createHintCode: 'A room code will be generated on creation.',
    createSubmitBtn: 'Create Room & Start',
    joinSubmitBtn: 'Join Room',
    saveEditBtn: 'Save Changes',

    // Controls modal
    controlsModalTitle: 'Keyboard Controls',
    controlsResetBtn: 'Reset Defaults',
    controlsCloseBtn: 'Close'
  }
};

export function normalizeLang(lang) {
  return String(lang || '').toLowerCase().startsWith('en') ? 'en' : 'pt';
}

export function getStoredLang() {
  try {
    if (typeof localStorage !== 'undefined') {
      return normalizeLang(localStorage.getItem(LANG_STORAGE_KEY) || 'pt');
    }
  } catch {}
  return 'pt';
}

export function setStoredLang(lang) {
  const safe = normalizeLang(lang);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LANG_STORAGE_KEY, safe);
    }
  } catch {}
  return safe;
}

export function translate(key, lang = 'pt', vars = null) {
  const safeLang = normalizeLang(lang);
  const dict = TRANSLATIONS[safeLang] || TRANSLATIONS.pt;
  let text = dict[key] ?? TRANSLATIONS.pt[key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return text;
}

export function applyStaticTranslations(doc, lang = 'pt') {
  if (!doc) return;
  const safeLang = normalizeLang(lang);
  if (doc.documentElement) {
    doc.documentElement.lang = safeLang === 'en' ? 'en' : 'pt-BR';
  }
  doc.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = translate(key, safeLang);
  });
  doc.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', translate(key, safeLang));
  });
  doc.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', translate(key, safeLang));
  });
  doc.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria');
    if (key) el.setAttribute('aria-label', translate(key, safeLang));
  });
}
