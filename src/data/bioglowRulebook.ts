import { DockLocation, MatDockConfig, RulebookKnowledge, RulebookMissionRule } from '../types/fll';

export const DEFAULT_MAT_DOCK_CONFIG: MatDockConfig = {
  m13: 'auto',
  m14: 'auto',
  m15: 'auto',
};

export const DOCK_LABELS: Record<DockLocation, string> = {
  auto: 'Automático',
  mina: 'Mina',
  cidade: 'Cidade',
  fazenda: 'Fazenda',
};

export const M15_BONUS_BY_DOCK: Record<Exclude<DockLocation, 'auto'>, string> = {
  mina: 'Bônus Ambiental (+10 pts) na MINA exige: Cobertura elevada.',
  cidade: 'Bônus Ambiental (+10 pts) na CIDADE exige: Claraboia totalmente instalada.',
  fazenda: 'Bônus Ambiental (+10 pts) na FAZENDA exige: Escotilha de compostagem aberta tocando o tapete.',
};

export const DEFAULT_BIOGLOW_RULEBOOK: RulebookKnowledge = {
  source: 'built_in',
  updatedAt: '2026-12-14T00:00:00.000Z',
  generalRules: [
    'REGRA FUNDAMENTAL (ZERO ALUCINAÇÃO): Uma missão SÓ pode ser pontuada ou marcada como concluída/parcial/não concluída se houver EVIDÊNCIA VISUAL SUFICIENTE daquela missão na mídia enviada. Se não aparecer no quadro ou estiver fora do enquadramento, classifique como "not_visible" (0 pts) — NUNCA invente ou presuma.',
    'PROIBIDO PONTUAR POR PROXIMIDADE: O robô apenas passar perto de uma missão NÃO conta como conclusão. É obrigatório verificar visualmente os requisitos exatos da regra (objeto levantado, abaixado, invertido, removido, encaixado ou tocando o tapete).',
    'REGRA DA M10 (MICRO-HABITATS): A aranha e o caramujo começam em posição pontuável (10 pts cada), MAS no relatório só podem ser pontuados se os habitats no centro do tapete estiverem VISIVELMENTE presentes e legíveis na imagem/vídeo. Se não aparecerem no quadro, classifique M10 como "not_visible" (0 pts).',
    'RESTRIÇÃO DE EQUIPAMENTO (PDF p.8): Aplicável ESTRITAMENTE às missões M01, M04, M05, M07, M09, M10, M12 e M15. Se um equipamento/robô estiver tocando o modelo de missão no final do round, aquela missão marca 0 pontos.',
    'CÂMERA, PERSPECTIVA E OCLUSÃO: Considere explicitamente o ângulo da câmera, inclinação, distância, sombras e iluminação. Se um requisito crítico (ex.: folga de toque no tapete, grilo escondido atrás do braço, base da M15 oculta) estiver obstruído ou ambíguo sem confirmação pós-movimento, classifique como "inconclusive" (0 pts, needsVerification=true) em vez de inventar pontos ou forçar falha falsa.',
    'SEQUÊNCIA TEMPORAL EM VÍDEO: Rastreie estado inicial -> interação do robô -> mudança de estado dos objetos -> estado final. Nunca duplique pontos da mesma missão ao longo de vários trechos.',
  ],
  interchangeableDockRules: [
    'M13, M14 e M15 são modelos de bases intercambiáveis fixados com Dual Lock nas 3 áreas de encaixe (Mina, Cidade e Fazenda) escolhidas pela equipe antes da partida.',
    'Sempre verifique qual modelo está posicionado em qual base antes de pontuar para não confundir M13 (Espécies-chave), M14 (Estação de Replantio) e M15 (Arquitetura Biocêntrica).',
    'Na M15, além dos 3 critérios principais de 10 pts (Cobertura elevada, Claraboia instalada, Escotilha aberta tocando tapete), existe apenas UM Bônus Ambiental (+10 pts) concedido se a construção atender à necessidade da base onde ela foi colocada: Mina = Cobertura elevada; Cidade = Claraboia instalada; Fazenda = Escotilha aberta tocando tapete.',
  ],
  missions: {
    M01: {
      code: 'M01',
      name: 'Levantamento com Drone',
      zone: 'Centro Inferior (próximo à Área de Lançamento Direita)',
      initialState: 'Drone preto/azul encostado no tapete sobre o trilho inclinado; placa Mapa LiDAR na posição inicial sem inversão e marcador vermelho fora da área de levantamento.',
      scoringRules:
        'O drone não está mais tocando o tapete = 20 pts. Bônus adicional: e o mapa LiDAR está completamente invertido com o marcador de varredura (peça vermelha) pelo menos parcialmente dentro da área de levantamento = +10 pts (total 30 pts). Valores válidos: [0, 20, 30].',
      commonTraps:
        'O bônus LiDAR (+10) é condicional ao drone NÃO tocar o tapete (não existe pontuação de 10 pts isolada). Equipamento tocando o modelo no fim zera a missão.',
      hasEquipmentConstraint: true,
      validScores: [0, 20, 30],
      zeroPointConditions: 'Drone tocando o tapete ao final da partida = 0 pts; equipamento tocando M01 = 0 pts.',
      simultaneousConditions: 'Bônus de +10 pts exige drone fora do tapete (20) + LiDAR completamente invertido + marcador vermelho ao menos parcialmente na área.',
      visualDifferentiation: 'Trilho inclinado inferior central com drone preto/azul + placa verde/preta; não confundir com M03 (rocha esquerda) nem M11 (tampa direita).',
    },
    M02: {
      code: 'M02',
      name: 'Sementes Explosivas',
      zone: 'Centro-Esquerda',
      initialState: 'Haste verde curva (pendúnculo) com as 3 sementes redondas presas/tocando o pendúnculo.',
      scoringRules:
        '10 pts para cada semente que NÃO está mais tocando o pendúnculo (máx 3 sementes = 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Conte com precisão quantas sementes realmente se desprenderam da haste verde. Se a semente caiu mas continua encostada no pendúnculo, não pontua.',
      hasEquipmentConstraint: false,
      validScores: [0, 10, 20, 30],
      zeroPointConditions: 'Todas as 3 sementes permanecem tocando o pendúnculo = 0 pts.',
      visualDifferentiation: 'Haste verde curva no centro-esquerda (diferente da trepadeira M08 na árvore central e das sementes M14 na estação intercambiável).',
    },
    M03: {
      code: 'M03',
      name: 'Vire a Rocha',
      zone: 'Lado Esquerdo Médio',
      initialState: 'Rocha cinza/verde na posição fechada inicial com a bandeira da pesquisa levantada.',
      scoringRules:
        'Bandeira da pesquisa baixada = 20 pts. Bônus adicional: e a pedra foi devolvida à sua posição inicial original = +10 pts (total 30 pts). Valores válidos: [0, 20, 30].',
      commonTraps:
        'Se apenas a pedra foi girada mas a bandeira continua levantada = 0 pts. Se a bandeira baixou mas a pedra não fechou na posição original = 20 pts.',
      hasEquipmentConstraint: false,
      validScores: [0, 20, 30],
      zeroPointConditions: 'Bandeira da pesquisa permanece erguida = 0 pts.',
      simultaneousConditions: 'Bônus (+10) exige bandeira baixada E pedra devolvida à posição inicial original.',
      visualDifferentiation: 'Bloco articulado cinza/verde com bandeira vermelha/branca na borda esquerda; distinto da tampa M11 na direita.',
    },
    M04: {
      code: 'M04',
      name: 'Folhas da Sorte',
      zone: 'Canto Superior Esquerdo',
      initialState: 'Ninho verde com 2 folhas marrons posicionadas e grilo-esperança verde em sua posição inicial.',
      scoringRules:
        '1 folha completamente removida sem tocar o ninho = 10 pts. Bônus: 2ª folha completamente removida sem tocar o ninho COM o grilo-esperança na posição inicial = +20 pts (total 30 pts). Valores válidos: [0, 10, 30].',
      commonTraps:
        'REGRA CRÍTICA (PDF p.9): Se o grilo-esperança for totalmente removido do ninho em qualquer momento, o bônus (+20) deixa de estar disponível. Se o grilo estiver fora do habitat da folha ao final da partida (mesmo parcialmente), a missão inteira marca ZERO PONTOS! Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 10, 30],
      zeroPointConditions: 'Grilo-esperança fora do habitat da folha ao final (mesmo parcialmente) = 0 pts; folhas ainda tocando o ninho = 0 pts; equipamento tocando = 0 pts.',
      simultaneousConditions: '30 pts exige ambas folhas completamente fora sem tocar o ninho E grilo-esperança na posição inicial sem ter sido removido.',
      visualDifferentiation: 'Ninho verde superior esquerdo com folhas marrons e grilo verde (não confundir com M06 formigas no topo direito).',
    },
    M05: {
      code: 'M05',
      name: 'Raízes que se estendem',
      zone: 'Topo Esquerdo (ao lado da M04)',
      initialState: 'Raiz verde/marrom recolhida dentro do tronco vertical.',
      scoringRules:
        'Apenas uma condição é possível: raiz parcialmente estendida = 10 pts OU raiz completamente estendida = 20 pts. Valores válidos: [0, 10, 20].',
      commonTraps:
        'Não some 10 + 20. Confirme visualmente se a barra deslizante atingiu o batente final (20) ou parou no meio (10). Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 10, 20],
      zeroPointConditions: 'Raiz na posição recolhida inicial = 0 pts; equipamento tocando = 0 pts.',
      visualDifferentiation: 'Tronco vertical marrom/verde no topo esquerdo; distinto do micélio branco M07 no topo direito.',
    },
    M06: {
      code: 'M06',
      name: 'Correria das Formigas Cortadeiras',
      zone: 'Topo Direita-Centro',
      initialState: 'Formiga afastada e fragmentos de folha fora do ninho.',
      scoringRules:
        'A formiga está tocando o ninho E os fragmentos de folha estão contidos dentro do ninho: 10 pts cada fragmento (máx 3 fragmentos = 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'CONDIÇÃO SIMULTÂNEA OBRIGATÓRIA: Se a formiga NÃO estiver tocando o ninho ao final, os fragmentos dentro do ninho valem 0 pts!',
      hasEquipmentConstraint: false,
      validScores: [0, 10, 20, 30],
      zeroPointConditions: 'Formiga não toca o ninho OU nenhum fragmento está contido dentro do ninho = 0 pts.',
      simultaneousConditions: 'Formiga tocando o ninho + cada fragmento contido no ninho.',
      visualDifferentiation: 'Ninho bege com braço branco Technic no topo direita-centro (não confundir com ninho verde M04 ou micélio branco M07).',
    },
    M07: {
      code: 'M07',
      name: 'Fungo Gigante',
      zone: 'Topo Direita (ao lado da M06)',
      initialState: 'Estrutura branca de micélio recolhida.',
      scoringRules:
        'O micélio está completamente estendido = 20 pts. Bônus: conexão com raiz totalmente expandida da equipe adversária = +10 pts adicionais (máx 20 pts em treino solo). Valores válidos: [0, 20, 30].',
      commonTraps:
        'Exige extensão completa (parcial vale 0 pts). Em mesa individual sem mesa adversária encaixada, nunca atribua 30 pts. Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 20, 30],
      zeroPointConditions: 'Micélio recolhido ou incompleto sem atingir extensão total = 0 pts; equipamento tocando = 0 pts.',
      simultaneousConditions: 'Bônus (+10) exige micélio estendido + mesa adversária conectada.',
      visualDifferentiation: 'Trilho/micélio branco no topo direito ao lado da M06 (não confundir com M05 na esquerda).',
    },
    M08: {
      code: 'M08',
      name: 'Emaranhado',
      zone: 'Centro Superior (base da grande árvore)',
      initialState: 'Trepadeira verde articulada recolhida/erguida sem encostar no tapete.',
      scoringRules:
        'A trepadeira está desenrolada e tocando o tapete = 30 pts. Valores válidos: [0, 30].',
      commonTraps:
        'É obrigatório que a ponta da trepadeira esteja tocando o tapete (apenas solta no ar vale 0 pts ou "inconclusive" se o ângulo ocultar o toque).',
      hasEquipmentConstraint: false,
      validScores: [0, 30],
      zeroPointConditions: 'Trepadeira erguida/enrolada ou claramente suspensa sem tocar o tapete = 0 pts.',
      visualDifferentiation: 'Trepadeira verde articulada na BASE da árvore central; separe claramente dos mecanismos no TOPO da mesma árvore (M09).',
    },
    M09: {
      code: 'M09',
      name: 'Plataforma de pesquisa',
      zone: 'Centro Superior (topo da grande árvore)',
      initialState: 'Plataforma bege abaixada, armadilha fotográfica não instalada e semente tocando a árvore.',
      scoringRules:
        '3 critérios independentes de 10 pts cada (máx 30 pts): (1) plataforma elevada (10), (2) armadilha fotográfica instalada (10), (3) semente não está mais tocando a árvore (10). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Avalie os 3 critérios separadamente sem misturar com a trepadeira verde da M08 na base da árvore. Equipamento tocando a M09 no fim zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 10, 20, 30],
      zeroPointConditions: 'Nenhum dos 3 critérios cumprido = 0 pts; equipamento tocando o modelo no final = 0 pts.',
      visualDifferentiation: 'Plataforma bege no alto da árvore + câmera + semente presa ao tronco (distinta da trepadeira M08 na base).',
    },
    M10: {
      code: 'M10',
      name: 'Micro-habitats sensíveis',
      zone: 'Floresta Central',
      initialState: 'Habitat da aranha e habitat do caramujo JÁ começam em suas posições iniciais originais.',
      scoringRules:
        'Habitat da aranha em sua posição inicial original = 10 pts; habitat do caramujo em sua posição inicial original = 10 pts (máx 20 pts). Valores válidos: [0, 10, 20].',
      commonTraps:
        'NUNCA presuma nem pontue M10 se os habitats centrais NÃO aparecerem claramente no vídeo/foto! Se estiverem fora do enquadramento, marque "not_visible". Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 10, 20],
      zeroPointConditions: 'Habitats deslocados/derrubados da posição inicial ou tocados por equipamento no final = 0 pts; fora do enquadramento = not_visible (0 pts).',
      visualDifferentiation: 'Moldura branca da aranha + base do caramujo na região central do tapete.',
    },
    M11: {
      code: 'M11',
      name: 'Janela para o Passado',
      zone: 'Centro-Direita',
      initialState: 'Cobertura/tampa articulada da raiz levantada/fechada.',
      scoringRules:
        'A cobertura da raiz está abaixada, tocando o tapete = 20 pts. Valores válidos: [0, 20].',
      commonTraps:
        'Confirme se a tampa abaixou completamente até tocar o tapete (se parou inclinada no meio = 0 pts).',
      hasEquipmentConstraint: false,
      validScores: [0, 20],
      zeroPointConditions: 'Cobertura levantada ou travada no ar sem tocar o tapete = 0 pts.',
      visualDifferentiation: 'Estrutura marrom articulada no centro-direita; distinto da rocha M03 na esquerda.',
    },
    M12: {
      code: 'M12',
      name: 'Ancião da Floresta',
      zone: 'Extremidade Direita',
      initialState: 'Bengala abaixada e suporte do tirante fora do poste.',
      scoringRules:
        'Bengala totalmente erguida tocando a árvore = 20 pts; suporte do tirante encaixado em volta do poste = +10 pts (máx 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Avalie os 2 sub-itens independentemente. Se a bengala subiu pela metade sem tocar a árvore, não pontua 20. Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      validScores: [0, 10, 20, 30],
      zeroPointConditions: 'Bengala abaixada/não tocando a árvore e suporte fora do poste = 0 pts; equipamento tocando = 0 pts.',
      visualDifferentiation: 'Árvore inclinada com bengala vermelha + tirante na extremidade direita do tapete.',
    },
    M13: {
      code: 'M13',
      name: 'Espécies-chave',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Árvores jovens abaixadas na plataforma de restauração e peça de espécie-chave fora da plataforma.',
      scoringRules:
        'Espécie-chave da equipe está na plataforma de restauração E as árvores jovens são içadas = 30 pts. Valores válidos: [0, 30].',
      commonTraps:
        'Sem pontuação parcial: só pontua 30 pts quando a peça estiver posicionada E as árvores jovens tiverem subido.',
      hasEquipmentConstraint: false,
      interchangeableDock: true,
      validScores: [0, 30],
      zeroPointConditions: 'Peça fora da plataforma OU árvores jovens ainda abaixadas = 0 pts.',
      simultaneousConditions: 'Espécie-chave na plataforma E árvores jovens içadas.',
      visualDifferentiation: 'Plataforma preta/verde com árvores verdes articuladas montada sobre uma das 3 bases intercambiáveis.',
    },
    M14: {
      code: 'M14',
      name: 'Sementes da Renovação',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Sementes fora da estação de replantio.',
      scoringRules:
        'Cada semente contida na estação de replantio = 5 pts. Bônus adicional: e tocando o tapete = +5 pts cada (10 pts/semente, máx 3 sementes = 30 pts). Valores válidos: [0, 5, 10, 15, 20, 25, 30].',
      commonTraps:
        'Se as sementes estão na estação mas o ângulo impede confirmar se encostam no tapete por baixo, avalie se dá 5 pts/semente com "needsVerification=true" para confirmar o bônus (+5).',
      hasEquipmentConstraint: false,
      interchangeableDock: true,
      validScores: [0, 5, 10, 15, 20, 25, 30],
      zeroPointConditions: 'Nenhuma semente contida dentro da estação de replantio = 0 pts (proximidade externa não pontua).',
      simultaneousConditions: 'O bônus (+5 cada) exige que a semente esteja simultaneamente contida na estação E tocando o tapete.',
      visualDifferentiation: 'Caixa gradeada preta/marrom sobre uma das bases intercambiáveis (não confundir com M02 centro-esquerda).',
    },
    M15: {
      code: 'M15',
      name: 'Arquitetura Biocêntrica',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Cobertura abaixada, claraboia não instalada e escotilha de compostagem fechada.',
      scoringRules:
        '3 critérios independentes de 10 pts: (1) Cobertura elevada (10), (2) Claraboia totalmente instalada (10), (3) Escotilha de compostagem completamente aberta tocando o tapete (10). Bônus Ambiental (+10 pts, máx 1 bônus): se cumprir o item da base (Mina=cobertura elevada, Cidade=claraboia instalada, Fazenda=escotilha aberta). Valores válidos: [0, 10, 20, 30, 40].',
      commonTraps:
        'Apenas UM Bônus Ambiental é permitido (+10 pts). Se a base for Automático e não estiver legível na imagem, não invente o +10 de bônus sem evidência. Equipamento tocando zera.',
      hasEquipmentConstraint: true,
      interchangeableDock: true,
      validScores: [0, 10, 20, 30, 40],
      zeroPointConditions: 'Nenhum item concluído = 0 pts; equipamento tocando M15 ao final = 0 pts.',
      simultaneousConditions: 'Bônus Ambiental (+10) só existe quando a base (Mina/Cidade/Fazenda) casa com seu item específico concluído.',
      visualDifferentiation: 'Edificação colorida verde/amarela/azul/vermelha em uma das 3 bases intercambiáveis.',
    },
  },
};

export const BIOGLOW_MAT_SPATIAL_MAP = [
  'MAPA DE POSIÇÕES OFICIAL NO TAPETE BIOGLOW (use para localizar sem confundir):',
  '1. CANTO & LADO ESQUERDO (Oeste):',
  '   - M04 (Folhas da Sorte): Canto Superior Esquerdo — ninho verde com folhas marrons e grilo verde.',
  '   - M05 (Raízes que se estendem): Topo Esquerdo logo à direita da M04 — tronco vertical com raiz deslizante.',
  '   - M03 (Vire a Rocha): Borda Esquerda Média — bloco cinza/verde com bandeira lateral vermelha/branca.',
  '   - M02 (Sementes Explosivas): Centro-Esquerda — haste verde curva (pendúnculo) com até 3 sementes.',
  '2. CENTRO DO TAPETE & GRANDE ÁRVORE:',
  '   - M01 (Levantamento com Drone): Parte Inferior Central — drone preto/azul no trilho inclinado + placa LiDAR + marcador vermelho.',
  '   - M10 (Micro-habitats sensíveis): Floresta Central — moldura branca da aranha + base do caramujo.',
  '   - M08 (Emaranhado): Centro Superior na BASE da grande árvore — trepadeira verde articulada.',
  '   - M09 (Plataforma de pesquisa): Centro Superior no TOPO da grande árvore — plataforma bege + câmera + semente.',
  '3. LADO DIREITO (Leste):',
  '   - M06 (Correria das Formigas Cortadeiras): Topo Direita-Centro — ninho bege com braço branco + formiga + fragmentos.',
  '   - M07 (Fungo Gigante): Topo Direita ao lado da M06 — trilho branco de micélio.',
  '   - M11 (Janela para o Passado): Centro-Direita — cobertura marrom articulada.',
  '   - M12 (Ancião da Floresta): Extremidade Direita — árvore inclinada com bengala vermelha + tirante.',
  '4. AS 3 BASES INTERCAMBIÁVEIS (encaixe Dual Lock na Mina, Cidade e Fazenda):',
  '   - M13 (Espécies-chave): Plataforma com árvores jovens içadas e peça da espécie-chave.',
  '   - M14 (Sementes da Renovação): Estação de replantio gradeada com até 3 sementes.',
  '   - M15 (Arquitetura Biocêntrica): Edificação com cobertura, claraboia azul e escotilha + Bônus Ambiental.',
].join('\n');

export function buildRulebookRefereePromptSection(
  rulebook: RulebookKnowledge,
  dockConfig: MatDockConfig,
  allowedCodes: string[],
  captureMode: 'full_round' | 'execution' = 'full_round'
): string {
  const safeRulebook = rulebook || DEFAULT_BIOGLOW_RULEBOOK;
  const codeSet = new Set(allowedCodes.map((c) => c.trim().toUpperCase()));

  const dockLines: string[] = [];
  if (codeSet.has('M13')) {
    dockLines.push(
      `- M13 (Espécies-chave): Base configurada = ${DOCK_LABELS[dockConfig.m13].toUpperCase()}`
    );
  }
  if (codeSet.has('M14')) {
    dockLines.push(
      `- M14 (Sementes da Renovação): Base configurada = ${DOCK_LABELS[dockConfig.m14].toUpperCase()}`
    );
  }
  if (codeSet.has('M15')) {
    const m15Loc = dockConfig.m15;
    dockLines.push(
      `- M15 (Arquitetura Biocêntrica): Base configurada = ${DOCK_LABELS[m15Loc].toUpperCase()}. ${
        m15Loc === 'auto'
          ? 'Se o ícone da base não estiver visível na imagem/vídeo para confirmar o Bônus Ambiental (+10), NÃO invente o bônus: marque needsVerification = true e avalie apenas os 3 itens físicos visíveis.'
          : M15_BONUS_BY_DOCK[m15Loc]
      }`
    );
  }

  const missionDetails = allowedCodes
    .map((rawCode) => {
      const code = rawCode.trim().toUpperCase();
      const r: RulebookMissionRule | undefined =
        safeRulebook.missions?.[code] || DEFAULT_BIOGLOW_RULEBOOK.missions[code];
      if (!r) return '';
      return [
        `${code} — ${r.name} [Posição: ${r.zone}]${r.hasEquipmentConstraint ? ' [RESTRIÇÃO DE EQUIPAMENTO: se equipamento tocar no fim = 0 pts]' : ''}:`,
        `  • Estado Inicial: ${r.initialState}`,
        `  • Pontuação Oficial: ${r.scoringRules}`,
        r.simultaneousConditions ? `  • Condição Simultânea: ${r.simultaneousConditions}` : '',
        r.zeroPointConditions ? `  • Casos de ZERO PONTOS: ${r.zeroPointConditions}` : '',
        `  • Cuidado / Armadilhas: ${r.commonTraps}`,
        r.visualDifferentiation ? `  • Diferenciação Visual: ${r.visualDifferentiation}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .filter(Boolean)
    .join('\n');

  const modeRuleFocus =
    captureMode === 'execution'
      ? 'MODO EXECUÇÃO (SÓ O QUE O ROBÔ TOCOU/MOVEU): Avalie ESTRITAMENTE missões visíveis na mídia que o robô ou seus anexos tocaram/alteraram fisicamente. NUNCA inclua missões fora do quadro ou intocadas.'
      : 'MODO ROUND COMPLETO (TAPETE VISÍVEL): Audite as regiões do tapete QUE REALMENTE APARECEM NA MÍDIA ENVIADA. Missões fora do enquadramento devem receber status "not_visible" (0 pts) se solicitadas ou ser omitidas — JAMAIS invente missões ocultas!';

  return [
    `LIVRO DE REGRAS OFICIAL FLL BIOGLOW (${
      safeRulebook.source === 'built_in_plus_pdf' && safeRulebook.pdfFileName
        ? `PDF Oficial "${safeRulebook.pdfFileName}"`
        : 'PDF Oficial BIOGLOW Embutido'
    }):`,
    modeRuleFocus,
    BIOGLOW_MAT_SPATIAL_MAP,
    'REGRAS GERAIS OBRIGATÓRIAS DO TAPETE E ARBITRAGEM:',
    ...safeRulebook.generalRules.map((g, i) => `${i + 1}. ${g}`),
    ...(dockLines.length > 0
      ? ['CONFIGURAÇÃO DAS BASES INTERCAMBIÁVEIS DESTE ROUND:', ...dockLines]
      : []),
    ...(safeRulebook.interchangeableDockRules.length > 0
      ? ['REGRAS DAS BASES INTERCAMBIÁVEIS:', ...safeRulebook.interchangeableDockRules.map((x) => `- ${x}`)]
      : []),
    ...(safeRulebook.pdfSummaryNotes
      ? [`ATUALIZAÇÕES / NOTAS DO PDF OFICIAL: ${safeRulebook.pdfSummaryNotes}`]
      : []),
    'CRITÉRIOS DETALHADOS POR MISSÃO (INICIAL vs FINAL + POSIÇÃO + ZERO PONTOS):',
    missionDetails,
    'PROTOCOLO OBRIGATÓRIO DE CÂMERA & DÚVIDA: Se uma missão estiver parcialmente obstruída, com sombra/ângulo que impeça confirmar toque no tapete/encaixe ou contato com equipamento, NÃO presuma sucesso: use status "inconclusive" (ou pontue apenas os sub-critérios 100% confirmados) e marque "needsVerification": true com pergunta objetiva.',
  ].join('\n');
}

export function applyRulebookConsistencyChecks(
  mission: {
    missionCode: string;
    estimatedScore: number;
    evidenceDescription: string;
    needsVerification?: boolean;
    verificationQuestion?: string;
    ruleReference?: string;
  },
  dockConfig?: MatDockConfig,
  captureMode: 'full_round' | 'execution' = 'full_round'
): {
  estimatedScore: number;
  needsVerification: boolean;
  verificationQuestion?: string;
  ruleReference?: string;
} {
  const code = String(mission.missionCode || '').toUpperCase();
  let score = Number(mission.estimatedScore) || 0;
  let needsVerification = Boolean(mission.needsVerification);
  let verificationQuestion = mission.verificationQuestion?.trim() || undefined;
  let ruleReference = mission.ruleReference?.trim() || undefined;
  const ev = String(mission.evidenceDescription || '').toLowerCase();

  if (
    captureMode === 'execution' &&
    code === 'M10' &&
    score > 0 &&
    (ev.includes('intact') || ev.includes('inicial') || ev.includes('não toc') || ev.includes('nao toc') || ev.includes('sem intera'))
  ) {
    needsVerification = true;
    verificationQuestion =
      verificationQuestion ||
      'No modo Execução, o robô realmente tocou/atuou na M10 ou ela apenas começou pronta sem ação do robô?';
    ruleReference = ruleReference || 'Modo Execução — Pontua apenas o que o robô tocou/alterou';
  }

  // M07 opponent-table bonus sanity check in solo training
  if (code === 'M07' && score === 30 && !ev.includes('advers') && !ev.includes('outra mesa')) {
    needsVerification = true;
    verificationQuestion =
      verificationQuestion ||
      'A M07 recebeu 30 pts (inclui bônus de mesa adversária +10). Em treino com uma única mesa, o máximo é 20 pts — confirmar?';
    ruleReference = ruleReference || 'M07 — Bônus +10 pts apenas com conexão na mesa adversária';
  }

  // M15 dock-specific Environmental Bonus check (+10 pts)
  if (code === 'M15' && dockConfig && dockConfig.m15 !== 'auto' && score >= 10) {
    const loc = dockConfig.m15;
    const dockRuleText = M15_BONUS_BY_DOCK[loc];
    if (score === 40) {
      ruleReference = ruleReference || `M15 na base ${DOCK_LABELS[loc]}: ${dockRuleText}`;
    } else if (score >= 20 && !needsVerification) {
      ruleReference = ruleReference || `Base M15: ${DOCK_LABELS[loc]}`;
    }
  } else if (code === 'M15' && score === 40 && (!dockConfig || dockConfig.m15 === 'auto')) {
    needsVerification = true;
    verificationQuestion =
      verificationQuestion ||
      'A M15 recebeu 40 pts (com Bônus Ambiental +10). Confirme em qual base (Mina/Cidade/Fazenda) a M15 está e se o item daquela base foi concluído.';
    ruleReference = ruleReference || 'M15 — Bônus Ambiental depende da base escolhida';
  }

  // M14 floor-touching check (5 pts vs 10 pts per seed)
  if (
    code === 'M14' &&
    score > 0 &&
    score % 10 === 0 &&
    !ev.includes('tapete') &&
    !ev.includes('chão') &&
    !ev.includes('chao') &&
    !ev.includes('suspens') &&
    !ev.includes('encost')
  ) {
    needsVerification = true;
    verificationQuestion =
      verificationQuestion ||
      'As sementes dentro da estação da M14 estão tocando o tapete por baixo (+5 pts bônus cada) ou apenas suspensas na caixa (5 pts cada)?';
    ruleReference = ruleReference || 'M14 — 5 pts na estação + 5 pts bônus se tocar o tapete';
  }

  return {
    estimatedScore: score,
    needsVerification,
    verificationQuestion,
    ruleReference,
  };
}
