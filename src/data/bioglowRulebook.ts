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
    'ESTADO INICIAL vs FINAL: Compare sempre o início com o fim. Sempre que um modelo mudar da posição inicial OU cumprir o estado final pontuável OU o robô interagir diretamente com ele, INCLUA essa missão em missionsDetected (nunca omita em silêncio).',
    'REGRA DA M10 (MICRO-HABITATS): A aranha e o caramujo começam na posição inicial pontuando 10 pts cada (máx 20 pts). No modo ROUND COMPLETO, pontue M10 sempre que os habitats intactos estiverem visíveis no tapete. No modo EXECUÇÃO, só inclua M10 se o robô passou perto/tocou ou se o operador marcou M10.',
    'CHASSI TAPANDO O MECANISMO: Em vídeos reais da mesa, o chassi do robô frequentemente encobre o pino/alavanca durante a ação. Se o robô entrou na zona da missão e/ou a peça mudou de posição depois, PONTUE a missão e use needsVerification = true se quiser que o operador confirme um detalhe fino.',
    'TOQUE vs CONTIDO ("Touching" / "In") & EQUIPAMENTO: Quando a regra exige "tocando o tapete" (M08, M11, M14 bônus, M15 escotilha) ou "sem equipamento" (M01, M04, M05, M07, M09, M10, M12, M15) e o ângulo da câmera não permitir ver 2mm de folga, NÃO zere nem omita: pontue o estado visual aparente com needsVerification = true e pergunte ao operador.',
    'TENTATIVAS FALHAS VISÍVEIS: Se o robô visivelmente empurrou/tocou uma missão mas não a concluiu, registre a missão com status "failed", estimatedScore = 0 e needsVerification = true explicando o que ocorreu.',
    'M07 EM ROUND TEST SOLO: O bônus de +10 pts da M07 exige conexão com a raiz da mesa adversária. Em treinos individuais com apenas uma mesa, a pontuação máxima visível da M07 é 20 pts.',
  ],
  interchangeableDockRules: [
    'M13, M14 e M15 são modelos de bases intercambiáveis fixados com Dual Lock nas 3 áreas de encaixe (Mina, Cidade e Fazenda) escolhidas pela equipe antes da partida.',
    'Sempre verifique qual modelo está posicionado em qual base para não confundir M13 (Espécies-chave), M14 (Estação de Replantio) e M15 (Arquitetura Biocêntrica).',
    'Na M15, além dos 3 critérios principais de 10 pts (Cobertura elevada, Claraboia instalada, Escotilha aberta tocando tapete), existe apenas UM Bônus Ambiental (+10 pts) concedido se a construção atender à necessidade da base onde ela foi colocada: Mina = Cobertura elevada; Cidade = Claraboia instalada; Fazenda = Escotilha aberta tocando tapete.',
  ],
  missions: {
    M01: {
      code: 'M01',
      name: 'Levantamento com Drone',
      zone: 'Centro Inferior (próximo à Área de Lançamento Direita)',
      initialState: 'Drone preto/azul encostado no tapete sobre o trilho inclinado; placa Mapa LiDAR na posição inicial sem inversão e marcador vermelho fora da área de levantamento.',
      scoringRules:
        'Drone levantado fora do tapete = 20 pts. Bônus adicional: mapa LiDAR invertido com marcador vermelho na área de levantamento = +10 pts (total 30 pts). Valores válidos: [0, 20, 30].',
      commonTraps:
        'Se o drone visivelmente subiu na rampa/trilho mas o contato residual com o tapete ou marcador vermelho não estiver nítido na câmera, pontue 20 pts com needsVerification = true para o operador confirmar.',
      hasEquipmentConstraint: true,
    },
    M02: {
      code: 'M02',
      name: 'Sementes Explosivas',
      zone: 'Centro-Esquerda',
      initialState: 'Haste verde curva (pendúnculo) com as 3 sementes redondas presas/tocando o pendúnculo.',
      scoringRules:
        '10 pts para cada semente que NÃO está mais tocando o pendúnculo (máx 3 sementes = 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Diferencie a haste verde curva da M02 (centro-esquerda) da trepadeira da M08 (árvore central superior) e da raiz da M05 (topo-esquerda). Se algumas sementes caíram e a contagem exata (1, 2 ou 3) estiver difícil de longe, estime e marque needsVerification = true.',
      hasEquipmentConstraint: false,
    },
    M03: {
      code: 'M03',
      name: 'Vire a Rocha',
      zone: 'Lado Esquerdo Médio',
      initialState: 'Rocha cinza/verde na posição fechada inicial com a bandeira da pesquisa levantada.',
      scoringRules:
        'Bandeira da pesquisa abaixada = 20 pts. Bônus adicional: pedra devolvida à posição inicial fechada = +10 pts (total 30 pts). Valores válidos: [0, 20, 30].',
      commonTraps:
        'Se a bandeira baixou mas a pedra ficou aberta/girada fora da posição original, pontue 20 pts (não 30 pts).',
      hasEquipmentConstraint: false,
    },
    M04: {
      code: 'M04',
      name: 'Folhas da Sorte',
      zone: 'Canto Superior Esquerdo',
      initialState: 'Ninho verde com as folhas marrons posicionadas e o grilo-esperança verde em sua posição inicial no topo/habitat.',
      scoringRules:
        '1 folha removida sem tocar o ninho = 10 pts. 2ª folha removida sem tocar o ninho COM grilo-esperança no habitat = 30 pts. Se o grilo-esperança sair claramente do habitat = 0 pts (status failed). Valores válidos: [0, 10, 30].',
      commonTraps:
        'Verifique se o grilo verde permaneceu no topo/habitat. Se folhas saíram do ninho mas não der para ver o grilo com clareza na câmera, pontue as folhas removidas e marque needsVerification = true.',
      hasEquipmentConstraint: true,
    },
    M05: {
      code: 'M05',
      name: 'Raízes que se estendem',
      zone: 'Topo Esquerdo (ao lado da M04)',
      initialState: 'Raiz verde/marrom recolhida dentro do tronco vertical.',
      scoringRules:
        'Raiz parcialmente estendida = 10 pts; raiz completamente estendida até o batente = 20 pts. Valores válidos: [0, 10, 20].',
      commonTraps:
        'Se a raiz saiu da posição recolhida mas o batente final estiver parcialmente coberto, marque 10 ou 20 pts com needsVerification = true.',
      hasEquipmentConstraint: true,
    },
    M06: {
      code: 'M06',
      name: 'Correria das Formigas Cortadeiras',
      zone: 'Topo Direita-Centro',
      initialState: 'Formiga fora do contato final esperado e fragmentos de folha fora do ninho.',
      scoringRules:
        'Formiga tocando o ninho E cada fragmento de folha dentro do ninho = 10 pts cada (máx 3 fragmentos = 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Avalie o conjunto formiga + ninho + fragmentos. Se fragmentos entraram mas o toque da formiga estiver no limite visual, pontue e marque needsVerification = true.',
      hasEquipmentConstraint: false,
    },
    M07: {
      code: 'M07',
      name: 'Fungo Gigante',
      zone: 'Topo Direita (ao lado da M06)',
      initialState: 'Estrutura branca de micélio recolhida.',
      scoringRules:
        'Micélio completamente estendido = 20 pts. Bônus de conexão com a raiz da mesa adversária = +10 pts (máx 20 pts em treino de mesa única). Valores válidos: [0, 20, 30].',
      commonTraps:
        'Em treino solo com apenas uma mesa visível, use 20 pts quando estendido.',
      hasEquipmentConstraint: true,
    },
    M08: {
      code: 'M08',
      name: 'Emaranhado',
      zone: 'Centro Superior (base da árvore grande)',
      initialState: 'Trepadeira verde articulada recolhida/erguida sem encostar no tapete.',
      scoringRules:
        'Trepadeira desenrolada e abaixada até o tapete = 30 pts. Valores válidos: [0, 30].',
      commonTraps:
        'Se a trepadeira verde desceu da árvore mas a folga com o tapete não estiver nítida de longe, pontue 30 pts com needsVerification = true para confirmar toque no tapete.',
      hasEquipmentConstraint: false,
    },
    M09: {
      code: 'M09',
      name: 'Plataforma de pesquisa',
      zone: 'Centro Superior (árvore alta)',
      initialState: 'Plataforma bege abaixada, armadilha fotográfica não instalada e semente tocando a árvore.',
      scoringRules:
        '3 critérios independentes de 10 pts cada (máx 30 pts): (1) plataforma elevada (10), (2) armadilha fotográfica instalada (10), (3) semente solta sem tocar a árvore (10). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Separe M09 (topo da árvore) de M08 (trepadeira na base da mesma árvore) e some cada sub-item realizado.',
      hasEquipmentConstraint: true,
    },
    M10: {
      code: 'M10',
      name: 'Micro-habitats sensíveis',
      zone: 'Floresta Central',
      initialState: 'Habitat da aranha e habitat do caramujo JÁ começam em suas posições iniciais originais.',
      scoringRules:
        'Habitat da aranha na posição inicial original = 10 pts; habitat do caramujo na posição inicial original = 10 pts (máx 20 pts). Valores válidos: [0, 10, 20].',
      commonTraps:
        'No modo Round Completo, inclua M10 sempre que os habitats intactos estiverem visíveis. No modo Execução, só inclua se o robô interagiu perto dela ou o operador selecionou M10.',
      hasEquipmentConstraint: true,
    },
    M11: {
      code: 'M11',
      name: 'Janela para o Passado',
      zone: 'Centro-Direita',
      initialState: 'Cobertura/tampa articulada da raiz levantada/fechada.',
      scoringRules:
        'Cobertura da raiz abaixada tocando o tapete = 20 pts. Valores válidos: [0, 20].',
      commonTraps:
        'Se a tampa abaixou e o toque final no tapete estiver na dúvida pela distância, pontue 20 pts com needsVerification = true; se parou claramente erguida no meio, registre failed (0 pts).',
      hasEquipmentConstraint: false,
    },
    M12: {
      code: 'M12',
      name: 'Ancião da Floresta',
      zone: 'Extremidade Direita',
      initialState: 'Bengala abaixada e suporte do tirante fora do poste.',
      scoringRules:
        'Bengala totalmente erguida tocando a árvore = 20 pts; suporte do tirante encaixado em volta do poste = +10 pts (máx 30 pts). Valores válidos: [0, 10, 20, 30].',
      commonTraps:
        'Avalie os 2 sub-itens separadamente; se o encaixe fino não estiver visível de longe, pontue o aparente e marque needsVerification = true.',
      hasEquipmentConstraint: true,
    },
    M13: {
      code: 'M13',
      name: 'Espécies-chave',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Árvores jovens abaixadas na plataforma de restauração e peça de espécie-chave da equipe fora da plataforma.',
      scoringRules:
        'Espécie-chave da equipe na plataforma de restauração E árvores jovens içadas = 30 pts. Valores válidos: [0, 30].',
      commonTraps:
        'Observe se o robô entregou/posicionou a peça na base e se as árvores jovens subiram.',
      hasEquipmentConstraint: false,
      interchangeableDock: true,
    },
    M14: {
      code: 'M14',
      name: 'Sementes da Renovação',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Sementes fora da estação de replantio.',
      scoringRules:
        'Cada semente contida na estação de replantio vale 5 pts; se TAMBÉM estiver tocando o tapete, ganha +5 pts bônus (10 pts por semente, máx 3 sementes = 30 pts). Valores válidos: [0, 5, 10, 15, 20, 25, 30].',
      commonTraps:
        'Se as sementes estiverem na estação mas a câmera não mostrar se tocam o tapete por baixo, dê a pontuação aparente e marque needsVerification = true para confirmar 5 vs 10 pts por semente.',
      hasEquipmentConstraint: false,
      interchangeableDock: true,
    },
    M15: {
      code: 'M15',
      name: 'Arquitetura Biocêntrica',
      zone: 'Base Intercambiável (Mina, Cidade ou Fazenda)',
      initialState: 'Cobertura abaixada, claraboia não instalada na posição final e escotilha de compostagem fechada.',
      scoringRules:
        '3 itens de 10 pts: (1) Cobertura elevada (10), (2) Claraboia instalada (10), (3) Escotilha de compostagem aberta tocando o tapete (10). BÔNUS AMBIENTAL (+10 pts, máx 1): se cumprir o requisito da base onde foi colocada (Mina=Cobertura, Cidade=Claraboia, Fazenda=Escotilha). Valores válidos: [0, 10, 20, 30, 40].',
      commonTraps:
        'Se a base for Automático e não der para ler o ícone abaixo do prédio para o Bônus Ambiental (+10 pts), pontue os itens visíveis e marque needsVerification = true.',
      hasEquipmentConstraint: true,
      interchangeableDock: true,
    },
  },
};

export const BIOGLOW_MAT_SPATIAL_MAP = [
  'MAPA DE POSIÇÕES OFICIAL NO TAPETE BIOGLOW (use para localizar sem confundir):',
  '1. CANTO & LADO ESQUERDO (perto da Área de Lançamento Esquerda / Oeste):',
  '   - M04 (Folhas da Sorte): Canto Superior Esquerdo — ninho verde com folhas marrons e grilo verde no topo.',
  '   - M05 (Raízes que se estendem): Topo Esquerdo logo à direita da M04 — tronco vertical com raiz deslizante.',
  '   - M03 (Vire a Rocha): Borda Esquerda Média — bloco cinza/verde com bandeira lateral vermelha/branca.',
  '   - M02 (Sementes Explosivas): Centro-Esquerda — haste verde curva (pendúnculo) com até 3 sementes redondas.',
  '2. CENTRO DO TAPETE & GRANDE ÁRVORE:',
  '   - M01 (Levantamento com Drone): Parte Inferior Central (próxima à Área de Lançamento Direita) — drone preto/azul no trilho inclinado + placa verde/preta LiDAR + marcador vermelho.',
  '   - M10 (Micro-habitats sensíveis): Floresta Central (2 pontos: moldura branca com aranha preta + base cinza/marrom com caramujo). JÁ COMEÇA PONTUANDO.',
  '   - M08 (Emaranhado): Centro Superior na BASE da grande árvore — trepadeira verde articulada que precisa tocar o tapete.',
  '   - M09 (Plataforma de pesquisa): Centro Superior no TOPO da grande árvore — plataforma bege elevada + armadilha fotográfica + semente solta.',
  '3. LADO DIREITO (perto da Área de Lançamento Direita / Leste):',
  '   - M06 (Correria das Formigas Cortadeiras): Topo Direita-Centro — ninho bege com braço branco, formiga tocando ninho e fragmentos dentro.',
  '   - M07 (Fungo Gigante): Topo Direita ao lado da M06 — trilho branco de micélio que se estende até o limite.',
  '   - M11 (Janela para o Passado): Centro-Direita — cobertura marrom articulada que abaixa até tocar o tapete.',
  '   - M12 (Ancião da Floresta): Extremidade Direita — árvore inclinada com bengala vermelha erguida e tirante em volta do poste.',
  '4. AS 3 BASES INTERCAMBIÁVEIS (encaixe Dual Lock na Mina, Cidade e Fazenda):',
  '   - M13 (Espécies-chave): Plataforma com árvores jovens içadas após encaixe da peça da equipe.',
  '   - M14 (Sementes da Renovação): Estação de replantio gradeada com até 3 sementes dentro (5 pts dentro / 10 pts se tocando o tapete).',
  '   - M15 (Arquitetura Biocêntrica): Prédio com cobertura verde elevada, claraboia azul e escotilha aberta + Bônus Ambiental da base onde está instalado.',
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
          ? 'Se não for possível identificar qual base está abaixo da M15 para o bônus ambiental (+10 pts), marque needsVerification = true e pergunte a base/bônus ao operador.'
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
        `${code} — ${r.name} [Posição: ${r.zone}]${r.hasEquipmentConstraint ? ' [RESTRIÇÃO DE EQUIPAMENTO]' : ''}:`,
        `  • Estado Inicial: ${r.initialState}`,
        `  • Pontuação Oficial: ${r.scoringRules}`,
        `  • Cuidado / Armadilhas: ${r.commonTraps}`,
      ].join('\n');
    })
    .filter(Boolean)
    .join('\n');

  const modeRuleFocus =
    captureMode === 'execution'
      ? 'MODO EXECUÇÃO (SÓ O QUE O ROBÔ TOCOU/MOVEU): Pontue ESTRITAMENTE as missões que o robô ou seus anexos tocaram, acionaram ou alteraram fisicamente neste trecho. NÃO inclua missões intocadas (como M10 parada no centro) a menos que o robô tenha interagido com ela.'
      : 'MODO ROUND COMPLETO (TAPETE TODO M01–M15): Varra TODAS as 4 regiões do tapete e TODAS as missões visíveis entre M01 e M15 para automatizar a pontuação inteira da mesa. Se a M10 (aranha/caramujo no centro) estiver visível e intacta em sua posição inicial ao fim, pontue M10 normalmente (10 ou 20 pts)!';

  return [
    `LIVRO DE REGRAS OFICIAL FLL BIOGLOW (${
      safeRulebook.source === 'built_in_plus_pdf' && safeRulebook.pdfFileName
        ? `Dossiê Oficial + PDF "${safeRulebook.pdfFileName}"`
        : 'Dossiê Oficial Completo'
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
      ? [`ATUALIZAÇÕES / NOTAS EXTRAÍDAS DO PDF OFICIAL: ${safeRulebook.pdfSummaryNotes}`]
      : []),
    'CRITÉRIOS DETALHADOS POR MISSÃO (INICIAL vs FINAL + POSIÇÃO + ARMADILHAS):',
    missionDetails,
    'REGRA DE DÚVIDA VISUAL (OBRIGATÓRIA): Se qualquer condição estiver ambígua pela câmera (ex: peça no limite do tapete, equipamento encostando no fim, semente tocando o chão da M14 ou base da M15 oculta), NÃO invente certeza: defina "needsVerification": true, escreva uma pergunta curta e direta em "verificationQuestion" e informe a regra em "ruleReference".',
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

  // In Execution mode, M10 only stays scored if the robot actually interacted with it (otherwise flag!)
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
