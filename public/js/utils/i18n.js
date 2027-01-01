/**
 * Sistema leve de tradução PT-BR / EN para o SouLinker (clean-room).
 */

export const LANG_STORAGE_KEY = 'sl_lang';

export const TRANSLATIONS = {
  pt: {
    // Topbar
    routesBtn: 'Áreas',
    routesBtnTitle: 'Recolher ou expandir painel de áreas',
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
    chooseGamePrompt: 'Carregue uma ROM para acompanhar suas áreas',
    tabCurrentRoute: 'Área Atual',
    tabAllRoutes: 'Todas',
    tabDeadRoutes: 'Cemitério',
    searchRoutePlaceholder: 'Buscar área...',
    statsSummary: '{open} livres · {active} ativas · {dead} inativas',
    teamPrefix: 'Time {team} · ',
    currentLocation: 'Localização Atual',
    statusAvailable: 'Livre',
    statusPartial: 'Aguardando dupla',
    statusLinked: 'Vinculada',
    statusFailed: 'Falhou',
    statusDeadRelease: 'Inativa (Release)',
    statusReleased: 'Release feito',
    noEncounterRecorded: 'Nenhum encontro registrado nesta área.',
    syncedNickname: 'Apelido sincronizado:',
    emptyDeadRoutes: 'Nenhuma área inativa ainda.',
    emptyRoutes: 'Nenhuma área encontrada.',
    failedLabel: 'Falhou',
    speciesOfRoute: 'Entidades da Área',
    extractedFromRom: '',

    // Console overlays & toolbar
    loadGbaRomTitle: 'Carregar ROM Portátil 32-bit (.gba)',
    loadGbaRomDesc: 'Selecione seu arquivo local (.gba). Nenhuma ROM ou patch é fornecido pelo aplicativo.',
    loadFireRedCoopDesc: 'Selecione sua ROM local (.gba) compatível com Perfil B para jogar em modo cooperativo.',
    loadEmeraldDesc: 'Selecione sua ROM local (.gba) compatível com Perfil A para jogar.',
    loadNdsRomTitle: 'Carregar ROM Tela Dupla (.nds)',
    loadNdsRomDesc: 'Selecione seu arquivo local (.nds) para jogar diretamente no navegador.',
    selectGbaRomBtn: 'Selecionar ROM .gba',
    selectNdsRomBtn: 'Selecionar ROM .nds',
    applyPatchBtn: '⚡ Aplicar Patch (.bps/.ips)',
    controlsBtn: 'Controles',
    controlsBtnTitle: 'Configurar teclas do controle',
    saveMenuBtn: 'Save ▾',
    saveMenuTitle: 'Opções de save, patch e ROM',
    changeRomBtn: '⟳ Trocar ROM',
    importSavBtn: '↑ Importar .sav',
    exportSavBtn: '↓ Exportar .sav',
    openSavesFolderBtn: '📂 Abrir pasta de saves',
    toggleFullscreenBtn: '⛶ Tela cheia (F11)',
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
    rightTabItems: 'Radar',
    rightTabStats: 'EV/IV',
    rightTabRules: 'Regras',
    rightTabLog: 'Log',

    // Co-op / Teams panel
    coopDuo: 'Dupla Co-op',
    coopSquad: 'Grupo Co-op',
    teamLabel: 'Time {team}',
    badgesCount: '{count}/8 Marcos',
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
    itemsCurrentMapAuto: 'Mapa Atual',
    itemsCurrentMapLoad: 'Mapa Atual',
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
    fieldConsole: 'Sistema',
    fieldYourName: 'Seu Nome',
    fieldGameMode: 'Modo de Jogo',
    fieldGame: 'Perfil',
    fieldYourTeam: 'Seu Time',
    fieldRoomPasswordOpt: 'Senha da Sala (Opcional)',
    fieldRoomPasswordPlaceholder: 'Deixe em branco para sala aberta',
    fieldRoomCode: 'Código da Sala',
    fieldRoomPasswordIfAny: 'Senha da Sala (se tiver)',
    rulesCollapseLabel: 'Regras da Sala (Opcional)',
    randomizerCollapseLabel: 'Randomizer (32-bit & Tela Dupla)',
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
    routesBtn: 'Areas',
    routesBtnTitle: 'Toggle areas sidebar',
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
    chooseGamePrompt: 'Load a ROM to track your areas',
    tabCurrentRoute: 'Current',
    tabAllRoutes: 'All',
    tabDeadRoutes: 'Inactive',
    searchRoutePlaceholder: 'Search area...',
    statsSummary: '{open} open · {active} active · {dead} inactive',
    teamPrefix: 'Team {team} · ',
    currentLocation: 'Current Location',
    statusAvailable: 'Open',
    statusPartial: 'Waiting partner',
    statusLinked: 'Linked',
    statusFailed: 'Failed',
    statusDeadRelease: 'Inactive (Release)',
    statusReleased: 'Released',
    noEncounterRecorded: 'No encounter recorded in this area.',
    syncedNickname: 'Synced nickname:',
    emptyDeadRoutes: 'No inactive areas yet.',
    emptyRoutes: 'No areas found.',
    failedLabel: 'Failed',
    speciesOfRoute: 'Area Entities',
    extractedFromRom: '',

    // Console overlays & toolbar
    loadGbaRomTitle: 'Load 32-bit Handheld ROM (.gba)',
    loadGbaRomDesc: 'Select your local file (.gba). No ROMs or patches are bundled with this app.',
    loadFireRedCoopDesc: 'Select your local Profile B (.gba) ROM for co-op play.',
    loadEmeraldDesc: 'Select your local Profile A (.gba) ROM to play.',
    loadNdsRomTitle: 'Load Dual-Screen ROM (.nds)',
    loadNdsRomDesc: 'Select your local file (.nds) to play directly in the browser.',
    selectGbaRomBtn: 'Select .gba ROM',
    selectNdsRomBtn: 'Select .nds ROM',
    applyPatchBtn: '⚡ Apply Patch (.bps/.ips)',
    controlsBtn: 'Controls',
    controlsBtnTitle: 'Configure keyboard controls',
    saveMenuBtn: 'Save ▾',
    saveMenuTitle: 'Save, patch, and ROM options',
    changeRomBtn: '⟳ Change ROM',
    importSavBtn: '↑ Import .sav',
    exportSavBtn: '↓ Export .sav',
    openSavesFolderBtn: '📂 Open saves folder',
    toggleFullscreenBtn: '⛶ Fullscreen (F11)',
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
    rightTabItems: 'Radar',
    rightTabStats: 'EV/IV',
    rightTabRules: 'Rules',
    rightTabLog: 'Log',

    // Co-op / Teams panel
    coopDuo: 'Co-op Duo',
    coopSquad: 'Co-op Squad',
    teamLabel: 'Team {team}',
    badgesCount: '{count}/8 Milestones',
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
    itemsEmptyCategory: 'No entries in this category for this area.',
    itemsCurrentMapAuto: 'Current Map',
    itemsCurrentMapLoad: 'Current Map',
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
    fieldConsole: 'System',
    fieldYourName: 'Your Name',
    fieldGameMode: 'Game Mode',
    fieldGame: 'Profile',
    fieldYourTeam: 'Your Team',
    fieldRoomPasswordOpt: 'Room Password (Optional)',
    fieldRoomPasswordPlaceholder: 'Leave blank for open room',
    fieldRoomCode: 'Room Code',
    fieldRoomPasswordIfAny: 'Room Password (if set)',
    rulesCollapseLabel: 'Room Rules (Optional)',
    randomizerCollapseLabel: 'Randomizer (32-bit & Dual-Screen)',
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
