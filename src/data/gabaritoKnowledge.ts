import type { FolderMissionReference } from '../types/fll';
import { classifyTierState } from '../utils/folderParser';

export interface IndexedGabaritoPhotoEntry {
  missionCode: string;
  tierKey: string;
  tierLabel: string;
  state: 'completa' | 'parcial' | 'incompleta';
  points: number;
  base64: string;
  fileName: string;
}

export interface MissionVisualChecklist {
  missionCode: string;
  keyObjects: string;
  completeVisualSignature: string;
  partialVisualSignature: string;
  zeroVisualSignature: string;
  confusionTwins: string[];
  perspectiveCaveats: string;
}

/**
 * Structured visual verification database derived from the official BIOGLOW model geometry
 * and the team's annotated Gabarito reference library (M01..M15).
 */
export const MISSION_VISUAL_CHECKLISTS: Record<string, MissionVisualChecklist> = {
  M01: {
    missionCode: 'M01',
    keyObjects: 'Drone preto/azul no trilho inclinado + placa verde/preta Mapa LiDAR + peça vermelha (marcador de varredura) na área de levantamento.',
    completeVisualSignature: 'Drone erguido no topo da rampa SEM tocar o tapete (20) + placa LiDAR completamente invertida com marcador vermelho pelo menos parcialmente dentro da área demarcada (+10 = 30 pts).',
    partialVisualSignature: 'Drone erguido fora do tapete (20 pts), porém placa LiDAR não foi invertida ou marcador vermelho ficou fora da área.',
    zeroVisualSignature: 'Drone apoiado na base do trilho tocando o tapete (0 pts), mesmo se a placa LiDAR tiver sido virada.',
    confusionTwins: ['M03', 'M11'],
    perspectiveCaveats: 'Em ângulo raso ou distante, confirme se há folga entre a base do drone e o tapete e se a placa LiDAR está totalmente virada.',
  },
  M02: {
    missionCode: 'M02',
    keyObjects: 'Haste verde curva (pendúnculo) no centro-esquerda com 3 sementes/vagens marrons/laranjas.',
    completeVisualSignature: 'Todas as 3 sementes soltas/caídas sem tocar a haste verde curva (30 pts).',
    partialVisualSignature: '1 semente caída sem tocar a haste (10 pts) ou 2 sementes caídas sem tocar a haste (20 pts).',
    zeroVisualSignature: 'Todas as 3 sementes continuam presas/tocando a haste verde (0 pts).',
    confusionTwins: ['M08', 'M05'],
    perspectiveCaveats: 'Conte quantas vagens permanecem penduradas na haste vs fora dela; semente que caiu mas ainda encosta no pendúnculo não pontua.',
  },
  M03: {
    missionCode: 'M03',
    keyObjects: 'Bloco cinza/verde articulado (rocha) na borda esquerda média + bandeira vermelha/branca de pesquisa.',
    completeVisualSignature: 'Bandeira vermelha/branca abaixada (20) E a pedra fechada de volta à posição inicial original (+10 = 30 pts).',
    partialVisualSignature: 'Bandeira abaixada, mas a pedra permaneceu aberta/tombada fora da posição original (20 pts).',
    zeroVisualSignature: 'Bandeira continua levantada na vertical (0 pts), mesmo que a rocha tenha se movido.',
    confusionTwins: ['M01', 'M11'],
    perspectiveCaveats: 'Observe sempre os dois elementos juntos: altura da bandeira + ângulo de fechamento da rocha.',
  },
  M04: {
    missionCode: 'M04',
    keyObjects: 'Ninho verde no canto superior esquerdo + 2 folhas marrons articuladas + grilo-esperança verde.',
    completeVisualSignature: '2ª folha completamente removida fora sem tocar o ninho + grilo verde na sua posição inicial (30 pts).',
    partialVisualSignature: '1 folha completamente removida sem tocar o ninho e grilo ainda dentro do habitat/ninho (10 pts).',
    zeroVisualSignature: 'Nenhuma folha removida (0 pts) OU grilo-esperança verde visivelmente fora do habitat da folha ao fim da partida (0 pts obrigatório!).',
    confusionTwins: ['M05', 'M06'],
    perspectiveCaveats: 'Confira obrigatoriamente se o grilo verde não caiu fora da área demarcada ao redor do ninho; uma folha apenas movida mas ainda tocando o ninho não conta.',
  },
  M05: {
    missionCode: 'M05',
    keyObjects: 'Tronco marrom vertical (topo esquerda à direita da M04) com alavanca/raiz deslizante verde/marrom.',
    completeVisualSignature: 'Raiz totalmente deslizada/estendida até o batente final visível (20 pts).',
    partialVisualSignature: 'Raiz deslizada parcialmente para fora do tronco sem atingir o fim do curso (10 pts).',
    zeroVisualSignature: 'Raiz totalmente recolhida na posição inicial fechada (0 pts).',
    confusionTwins: ['M07', 'M04'],
    perspectiveCaveats: 'Diferencie da M07 (micélio branco no topo direito). Verifique quanto do trilho da raiz se projetou para fora do tronco.',
  },
  M06: {
    missionCode: 'M06',
    keyObjects: 'Ninho bege com braço branco Technic (topo direita-centro) + formiga + até 3 fragmentos de folha.',
    completeVisualSignature: 'Formiga encostando/tocando o ninho E 3 fragmentos de folha contidos dentro do ninho (30 pts).',
    partialVisualSignature: 'Formiga tocando o ninho E 1 fragmento (10 pts) ou 2 fragmentos (20 pts) dentro do ninho.',
    zeroVisualSignature: 'Nenhum fragmento no ninho OU formiga fora do contato com o ninho (0 pts — pré-requisito obrigatório!).',
    confusionTwins: ['M07', 'M04'],
    perspectiveCaveats: 'Sem a formiga tocando o ninho, os fragmentos dentro do ninho não concedem pontos.',
  },
  M07: {
    missionCode: 'M07',
    keyObjects: 'Estrutura branca de micélio articulada com engrenagem no topo direito (ao lado da M06).',
    completeVisualSignature: 'Micélio branco completamente estendido para fora (20 pts; +10 bônus apenas se conectado à mesa adversária em torneio).',
    partialVisualSignature: 'Não há pontuação parcial de meio curso; sem extensão completa vale 0 pts (ou 20 pts sem bônus adversário).',
    zeroVisualSignature: 'Micélio recolhido/fechado ou apenas parcialmente movido sem extensão completa (0 pts).',
    confusionTwins: ['M05', 'M06'],
    perspectiveCaveats: 'Diferencie da M05 (tronco marrom/verde na esquerda). Em treino com 1 mesa, teto máximo visível é 20 pts.',
  },
  M08: {
    missionCode: 'M08',
    keyObjects: 'Trepadeira verde articulada presa na BASE/tronco da grande árvore central superior.',
    completeVisualSignature: 'Trepadeira verde totalmente desenrolada/abaixada até encostar claramente no tapete (30 pts).',
    partialVisualSignature: 'Não possui pontuação parcial oficial (ou toca o tapete = 30, ou não toca = 0).',
    zeroVisualSignature: 'Trepadeira erguida/enrolada na árvore ou suspensa sem tocar o tapete (0 pts).',
    confusionTwins: ['M09', 'M02'],
    perspectiveCaveats: 'A M08 compartilha a mesma grande árvore com a M09 (topo). Confira especificamente se a ponta inferior da trepadeira toca a superfície do tapete.',
  },
  M09: {
    missionCode: 'M09',
    keyObjects: 'TOPO da grande árvore central: plataforma bege móvel + armadilha fotográfica + semente solta.',
    completeVisualSignature: 'Plataforma bege elevada (10) + armadilha fotográfica instalada no encaixe (10) + semente solta fora da árvore (10) = 30 pts.',
    partialVisualSignature: 'Cada sub-item independente realizado vale 10 pts (10 ou 20 pts).',
    zeroVisualSignature: 'Plataforma abaixada, armadilha fora do encaixe e semente ainda tocando a árvore (0 pts).',
    confusionTwins: ['M08'],
    perspectiveCaveats: 'Não confunda M09 (topo da árvore: plataforma bege, câmera, semente) com M08 (trepadeira verde na base).',
  },
  M10: {
    missionCode: 'M10',
    keyObjects: 'Dois micro-habitats na floresta central: moldura branca com aranha preta + base cinza/marrom com caramujo.',
    completeVisualSignature: 'AMBOS os habitats visivelmente intactos em suas posições iniciais originais demarcadas no centro do tapete (20 pts).',
    partialVisualSignature: 'Apenas 1 dos habitats visivelmente na posição inicial e o outro deslocado/derrubado (10 pts).',
    zeroVisualSignature: 'Ambos deslocados das marcas originais ou fora da área (0 pts). SE NÃO ESTIVEREM VISÍVEIS NO ENQUADRAMENTO, marque "not_visible" (0 pts) — NUNCA pontue sem ver!',
    confusionTwins: ['M08', 'M09'],
    perspectiveCaveats: 'Exige visão clara do centro do tapete; nunca invente M10 quando a foto mostra apenas uma borda ou modelo isolado.',
  },
  M11: {
    missionCode: 'M11',
    keyObjects: 'Modelo marrom/vermelho-escuro no centro-direita com cobertura/tampa articulada da raiz.',
    completeVisualSignature: 'Cobertura articulada completamente abaixada tocando o tapete plano ao lado (20 pts).',
    partialVisualSignature: 'Sem pontuação parcial: se parou no meio do caminho sem tocar o tapete, vale 0 pts.',
    zeroVisualSignature: 'Cobertura erguida/fechada na vertical ou parada no meio sem encostar no tapete (0 pts).',
    confusionTwins: ['M03', 'M01'],
    perspectiveCaveats: 'Verifique se a aba inferior da cobertura encosta no tapete e não está travada inclinada.',
  },
  M12: {
    missionCode: 'M12',
    keyObjects: 'Árvore inclinada na extremidade direita com bengala vermelha articulada + suporte/laço vermelho de tirante e poste.',
    completeVisualSignature: 'Bengala vermelha totalmente erguida tocando a árvore (20) + suporte do tirante encaixado em volta do poste (+10 = 30 pts).',
    partialVisualSignature: 'Apenas bengala totalmente erguida tocando a árvore (20 pts) OU apenas suporte do tirante em volta do poste (10 pts).',
    zeroVisualSignature: 'Bengala abaixada sem tocar a árvore e tirante fora do poste (0 pts).',
    confusionTwins: ['M11', 'M09'],
    perspectiveCaveats: 'Avalie a posição da bengala e do suporte separadamente, verificando também que nenhum equipamento do robô toca o modelo.',
  },
  M13: {
    missionCode: 'M13',
    keyObjects: 'Base intercambiável preta/verde com plataforma de restauração, árvores jovens articuladas e peça colorida de espécie-chave da equipe.',
    completeVisualSignature: 'Peça da espécie-chave inserida/na plataforma E árvores jovens visivelmente içadas para cima (30 pts).',
    partialVisualSignature: 'Sem pontuação parcial: ambas as condições simultâneas são obrigatórias.',
    zeroVisualSignature: 'Árvores jovens continuam abaixadas/deitadas ou peça fora da plataforma (0 pts).',
    confusionTwins: ['M14', 'M15'],
    perspectiveCaveats: 'Observe se as árvores verdes jovens estão claramente erguidas na vertical.',
  },
  M14: {
    missionCode: 'M14',
    keyObjects: 'Base intercambiável com caixa gradeada preta/marrom (Estação de Replantio) + até 3 sementes soltas.',
    completeVisualSignature: '3 sementes contidas dentro da estação de replantio E tocando o tapete (3 × 10 = 30 pts).',
    partialVisualSignature: '1 a 3 sementes contidas na estação (5 pts cada) + bônus de +5 pts para cada uma que toca o tapete (5, 10, 15, 20 ou 25 pts).',
    zeroVisualSignature: 'Nenhuma semente contida dentro da estação de replantio (0 pts). Sementes apenas ao lado do lado de fora não pontuam.',
    confusionTwins: ['M13', 'M15', 'M02'],
    perspectiveCaveats: 'De cima ou em ângulo inclinado, confirme se a semente está realmente dentro do perímetro da estação e se encosta no tapete por baixo.',
  },
  M15: {
    missionCode: 'M15',
    keyObjects: 'Base intercambiável com prédio colorido: cobertura verde (topo), claraboia azul e escotilha lateral de compostagem.',
    completeVisualSignature: 'Cobertura elevada (10) + claraboia instalada no topo (10) + escotilha aberta tocando o tapete (10) + Bônus Ambiental da base correta (+10) = 40 pts.',
    partialVisualSignature: 'Qualquer subconjunto concluído: 10, 20 ou 30 pts (apenas 1 bônus ambiental possível: Mina=cobertura, Cidade=claraboia, Fazenda=escotilha).',
    zeroVisualSignature: 'Cobertura fechada, claraboia não instalada e escotilha fechada (0 pts).',
    confusionTwins: ['M13', 'M14'],
    perspectiveCaveats: 'Identifique o ícone da base abaixo (Mina, Cidade ou Fazenda) se não configurado manualmente antes de atribuir +10 de bônus ambiental.',
  },
};

/**
 * Normalizes and indexes EVERY reference image in a team/drive Gabarito map by mission and tier.
 * Ensures pointTiers from static JSON or Drive always populate completaFiles/parcialFiles/incompletaFiles.
 */
export function buildIndexedGabaritoMap(
  references: Record<string, FolderMissionReference>
): Map<string, IndexedGabaritoPhotoEntry[]> {
  const indexMap = new Map<string, IndexedGabaritoPhotoEntry[]>();

  for (const rawCode of Object.keys(references || {}).sort()) {
    const code = rawCode.trim().toUpperCase();
    const ref = references[rawCode];
    if (!ref) continue;

    const entries: IndexedGabaritoPhotoEntry[] = [];
    const seenDataPrefix = new Set<string>();

    const pushItem = (
      tierKey: string,
      tierLabel: string,
      points: number,
      explicitState: 'completa' | 'parcial' | 'incompleta' | undefined,
      fileName: string,
      rawB64?: string
    ) => {
      if (!rawB64 || rawB64.length < 40) return;
      const cleanB64 = rawB64.includes(';base64,') ? rawB64.split(';base64,')[1] || '' : rawB64;
      if (!cleanB64) return;
      const dedupeKey = `${tierKey}|${fileName}|${cleanB64.slice(0, 64)}`;
      if (seenDataPrefix.has(dedupeKey)) return;
      seenDataPrefix.add(dedupeKey);

      entries.push({
        missionCode: code,
        tierKey,
        tierLabel: tierLabel || tierKey,
        state: explicitState || classifyTierState(code, tierLabel || tierKey, points),
        points: Number(points) || 0,
        base64: cleanB64,
        fileName: fileName || 'gabarito.jpg',
      });
    };

    if (ref.pointTiers && Object.keys(ref.pointTiers).length > 0) {
      const sortedTiers = Object.entries(ref.pointTiers).sort(
        ([, a], [, b]) => (Number(b.points) || 0) - (Number(a.points) || 0)
      );
      for (const [tierKey, tier] of sortedTiers) {
        const pts = Number(tier.points) || 0;
        const lbl = String(tier.label || tierKey);
        const state = classifyTierState(code, lbl, pts);
        for (const f of Array.isArray(tier.files) ? tier.files : []) {
          pushItem(tierKey, f.tierLabel || lbl, typeof f.points === 'number' ? f.points : pts, state, f.name, f.base64);
        }
      }
    }

    for (const f of ref.completaFiles || []) {
      pushItem('completa', f.tierLabel || 'Completa', Number(f.points) || 30, 'completa', f.name, f.base64);
    }
    for (const f of ref.parcialFiles || []) {
      pushItem('parcial', f.tierLabel || 'Parcial', Number(f.points) || 10, 'parcial', f.name, f.base64);
    }
    for (const f of ref.incompletaFiles || []) {
      pushItem('0pts', f.tierLabel || 'Incompleta (0 pts)', 0, 'incompleta', f.name, f.base64);
    }

    if (entries.length > 0) {
      indexMap.set(code, entries);
    }
  }

  return indexMap;
}

/**
 * Selects the most relevant contrasting Gabarito images ONLY for the requested/visible missions:
 * always pairing completa + parcial (if exists) + incompleta (0 pts) per mission up to maxImages!
 */
export function selectGabaritoReferencesForMissions(
  indexMap: Map<string, IndexedGabaritoPhotoEntry[]>,
  targetMissionCodes: string[],
  maxImages = 10
): IndexedGabaritoPhotoEntry[] {
  const normalizedTargets = Array.from(
    new Set(targetMissionCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))
  );
  if (normalizedTargets.length === 0) return [];

  const chosen: IndexedGabaritoPhotoEntry[] = [];
  const usedKeys = new Set<string>();

  const tryPick = (entry: IndexedGabaritoPhotoEntry | undefined) => {
    if (!entry || chosen.length >= maxImages) return;
    const key = `${entry.missionCode}|${entry.tierKey}|${entry.fileName}`;
    if (usedKeys.has(key)) return;
    usedKeys.add(key);
    chosen.push(entry);
  };

  // Round 1: for every target mission, attach 1 completa + 1 incompleta (0 pts) contrast pair
  for (const code of normalizedTargets) {
    if (chosen.length >= maxImages) break;
    const list = indexMap.get(code) || [];
    if (list.length === 0) continue;
    const completeRef = list.find((e) => e.state === 'completa') || list.find((e) => e.points > 0);
    const zeroRef = list.find((e) => e.state === 'incompleta' || e.points === 0);
    tryPick(completeRef);
    tryPick(zeroRef);
  }

  // Round 2: attach intermediate/parcial states (e.g. 10pts / 20pts) for multi-tier missions
  for (const code of normalizedTargets) {
    if (chosen.length >= maxImages) break;
    const list = indexMap.get(code) || [];
    const partials = list.filter((e) => e.state === 'parcial');
    for (const p of partials) {
      tryPick(p);
      if (chosen.length >= maxImages) break;
    }
  }

  return chosen;
}

export function formatMissionChecklistPrompt(missionCodes: string[]): string {
  const lines: string[] = [];
  for (const raw of missionCodes) {
    const code = raw.trim().toUpperCase();
    const spec = MISSION_VISUAL_CHECKLISTS[code];
    if (!spec) continue;
    lines.push(
      [
        `CHECKLIST VISUAL ${code} (compare detalhes de posição, altura, encaixe e orientação):`,
        `  - Objetos-chave: ${spec.keyObjects}`,
        `  - Completa: ${spec.completeVisualSignature}`,
        spec.partialVisualSignature ? `  - Parcial: ${spec.partialVisualSignature}` : '',
        `  - 0 pts / Não concluída: ${spec.zeroVisualSignature}`,
        `  - Atenção câmera/perspectiva: ${spec.perspectiveCaveats} (Não confundir com: ${spec.confusionTwins.join(', ')})`,
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  return lines.join('\n');
}
