/**
 * 段付き周期構造のモデル。
 *
 * 「ブロック（カラム）はそれぞれ多層膜を 1 つ選び、基板上げの有無を持つ」
 * という組み立て規約をこのモジュールに閉じ込める（stack.ts の段付き版）。
 * ブロックが空なら選択中の多層膜だけの平面多層膜で、モード切替は存在しない —
 * 設定の結果としてどちらかになる。
 *
 * バックエンド検証スクリプト backend/scripts/stepped_grating_validation.py の
 * build_sim() と同じ水平スライス法の TypeScript 移植:
 * 全カラムの層境界（基板上げとペア境界の互い違い）を集めて水平スライスに分割し、
 * 各スライスを「矩形領域の並び」として表す。
 *
 * React に依存しない純粋なモジュールなので "use client" は付けない。
 */

import type {
  EditableLayer,
  LayerDTO,
  SimulationRequest,
} from "@/lib/api/client";
import type { Medium, Optics, Settings } from "@/lib/stack";
import { apiOptics, toSimulationRequest } from "@/lib/stack";

/** 多層膜 1 つ分。films は入射側（上）→ 基板側（下）の順。 */
export type Stack = { id: string; name: string; films: EditableLayer[] };

export const DEFAULT_STACK_ID = "stack-1";

export const DEFAULT_STACKS: Stack[] = [
  { id: DEFAULT_STACK_ID, name: "多層膜 A", films: [] },
];

/** id の多層膜。削除済みの id は先頭の多層膜として扱う。 */
export function stackOf(stacks: Stack[], stackId: string): Stack {
  return stacks.find((s) => s.id === stackId) ?? stacks[0];
}

/** まだ使われていない「多層膜 A, B, …」の名前。 */
export function nextStackName(stacks: Stack[]): string {
  const used = new Set(stacks.map((s) => s.name));
  for (let i = 0; ; i++) {
    const letter = String.fromCharCode(65 + (i % 26));
    const name = `多層膜 ${letter}${i < 26 ? "" : Math.floor(i / 26) + 1}`;
    if (!used.has(name)) return name;
  }
}

/** 段差の 1 ブロック（カラム）。id は React のキー用。 */
export type StepBlock = {
  id: string;
  widthNm: number;
  raised: boolean;
  stackId: string;
};

/** 段差の設定。blocks が空 = 段差なし = 平面多層膜。 */
export type SteppedConfig = {
  raiseNm: number;
  blocks: StepBlock[];
  /**
   * 上面を揃えるか。true のとき、各ブロックの台座の高さは「いちばん厚い多層膜との
   * 膜厚の差」になり、raiseNm とブロックの raised は使わない。
   */
  alignTops: boolean;
  /** 最大回折次数 M（m = -M〜+M を計算に含める）。基底数は 2M+1。 */
  maxOrder: number;
};

/**
 * 最大回折次数の既定値（基底数 23）と UI で許す上限。
 * M=11 は参照構造(900/300 ブロック・TiO2/SiO2 7 ペア)で M=30 との差が
 * 全点 ≤0.03 に収まることを確認済み。計算量は基底数のほぼ 3 乗なので
 * M=30 比で約 18 倍速い。より細かいパターンで収束が怪しいときは UI で上げる。
 */
export const DEFAULT_MAX_ORDER = 11;
export const MAX_ORDER_LIMIT = 30;

export const DEFAULT_STEPPED: SteppedConfig = {
  raiseNm: 235, // 研究の設計値 λ0/2（λ0 = 470nm）
  blocks: [],
  alignTops: false,
  maxOrder: DEFAULT_MAX_ORDER,
};

/** 段差が設定されているか（= 段付き周期構造として計算するか）。 */
export function isStepped(config: SteppedConfig): boolean {
  return config.blocks.some((b) => b.widthNm > 0);
}

export function filmsThicknessNm(stack: Stack): number {
  return stack.films.reduce((sum, l) => sum + l.thicknessNm, 0);
}

/** 総膜厚 heightNm の多層膜の上面を topNm に合わせるための台座の高さ。 */
export function raiseToAlignNm(heightNm: number, topNm: number): number {
  // 総膜厚が同じでも足す順で 1e-14 程度ずれる。層境界と同じ精度で 0 に丸める。
  return topNm - heightNm < 1e-6 ? 0 : topNm - heightNm;
}

/** ブロックごとの台座（基板上げ）の高さ。幅 0 のブロックも含め blocks と同じ並び。 */
export function blockRaisesNm(stacks: Stack[], config: SteppedConfig): number[] {
  if (!config.alignTops) {
    return config.blocks.map((b) => (b.raised ? config.raiseNm : 0));
  }
  const heights = config.blocks.map((b) =>
    filmsThicknessNm(stackOf(stacks, b.stackId)),
  );
  const top = Math.max(
    0,
    ...heights.filter((_, i) => config.blocks[i].widthNm > 0),
  );
  return heights.map((h) => raiseToAlignNm(h, top));
}

/** 単位胞の周期（全ブロック幅の合計）。 */
export function periodNm(config: SteppedConfig): number {
  return config.blocks.reduce((sum, b) => sum + b.widthNm, 0);
}

// 入射媒質は空気に固定（stack.ts の規約と同じ。スライスの背景材料にも使う）。
const AIR: Medium = { name: "空気", n: 1.0, k: 0 };

/** 1 カラムを構成するスラブ（下 = 基板側 → 上 = 入射側の順）。 */
export type Slab = { name: string; thicknessNm: number } & Optics;

export function columnProfile(
  films: EditableLayer[],
  substrate: Medium,
  raiseNm: number,
): Slab[] {
  const prof: Slab[] = [];
  if (raiseNm > 0) {
    // 基板上げ = 基板材料の台座。名前も基板と揃え、断面図で同じ色になるようにする
    prof.push({ ...substrate, thicknessNm: raiseNm });
  }
  // films は入射側（上）→ 基板側（下）の順なので、下から積むために反転する
  for (const l of [...films].reverse()) {
    prof.push({
      name: l.name,
      thicknessNm: l.thicknessNm,
      n: l.n,
      k: l.k,
      materialId: l.materialId,
    });
  }
  return prof;
}

/** プロファイル中の高さ z の材料。スタックの上（空気）なら null。 */
export function materialAt(prof: Slab[], zNm: number): Slab | null {
  let z0 = 0;
  for (const slab of prof) {
    if (z0 <= zNm && zNm < z0 + slab.thicknessNm) return slab;
    z0 += slab.thicknessNm;
  }
  return null;
}

/**
 * 現在の入力から API リクエストを組み立てる。
 * 段差が無ければ、選択中の多層膜を平面版（toSimulationRequest）にそのまま委譲する。
 */
export function toSteppedSimulationRequest(
  settings: Settings,
  stacks: Stack[],
  activeStackId: string,
  substrate: Medium,
  config: SteppedConfig,
): SimulationRequest {
  if (!isStepped(config)) {
    return toSimulationRequest(
      settings,
      stackOf(stacks, activeStackId).films,
      substrate,
    );
  }

  // カラム（x 方向の区間）と、その z プロファイル
  const raises = blockRaisesNm(stacks, config);
  const columns: { xNm: number; widthNm: number; prof: Slab[] }[] = [];
  let x = 0;
  for (const [i, b] of config.blocks.entries()) {
    if (b.widthNm <= 0) continue;
    columns.push({
      xNm: x,
      widthNm: b.widthNm,
      prof: columnProfile(
        stackOf(stacks, b.stackId).films,
        substrate,
        raises[i],
      ),
    });
    x += b.widthNm;
  }
  const period = x;

  // 全カラムの層境界を集めて z 方向のスライスを作る（浮動小数の同値判定は丸めで）
  const breaks = new Set<number>([0]);
  for (const col of columns) {
    let z = 0;
    for (const slab of col.prof) {
      z += slab.thicknessNm;
      breaks.add(Math.round(z * 1e6) / 1e6);
    }
  }
  const zs = [...breaks].sort((a, b) => a - b);

  // 入射側（上）の半無限空気層 → スライスを上から順に → 基板の半無限層
  const layers: LayerDTO[] = [
    { name: AIR.name, thicknessNm: 0, n: AIR.n, k: AIR.k, regions: [] },
  ];
  for (let i = zs.length - 2; i >= 0; i--) {
    const zMid = (zs[i] + zs[i + 1]) / 2;
    const regions = columns.flatMap((col) => {
      const slab = materialAt(col.prof, zMid);
      return slab === null
        ? []
        : [
            {
              shape: "stripe" as const,
              xNm: col.xNm,
              widthNm: col.widthNm,
              ...apiOptics(slab),
            },
          ];
    });
    layers.push({
      name: `slice${i}`,
      thicknessNm: zs[i + 1] - zs[i],
      n: AIR.n,
      k: AIR.k,
      regions,
    });
  }
  layers.push({
    name: substrate.name,
    thicknessNm: 0,
    ...apiOptics(substrate),
    regions: [],
  });

  return {
    ...settings,
    // thetaDeg はスキーマ上必須だが、sweep API は thetaDegs のみ参照するため 0 固定
    thetaDeg: 0,
    // 基底数は最大回折次数から決まる（m = -M〜+M の 2M+1 本）
    numBasis: 2 * config.maxOrder + 1,
    periodNm: period,
    layers,
  };
}

/** 表示用: 1 カラム分の描画情報。slabs は下から順で、zNm はカラム内の下端高さ。 */
export type StructureColumn = {
  xNm: number;
  widthNm: number;
  stackName: string;
  slabs: (Slab & { zNm: number })[];
};

/**
 * 断面図用のカラム分解。計算用スライサーと同じ columnProfile を源にするので、
 * 表示される構造と計算される構造は常に一致する。ブロックが空なら空配列。
 */
export function structureColumns(
  stacks: Stack[],
  substrate: Medium,
  config: SteppedConfig,
): { periodNm: number; columns: StructureColumn[] } {
  const raises = blockRaisesNm(stacks, config);
  const columns: StructureColumn[] = [];
  let x = 0;
  for (const [i, b] of config.blocks.entries()) {
    if (b.widthNm <= 0) continue;
    let z = 0;
    const stack = stackOf(stacks, b.stackId);
    const slabs = columnProfile(
      stack.films,
      substrate,
      raises[i],
    ).map((slab) => {
      const placed = { ...slab, zNm: z };
      z += slab.thicknessNm;
      return placed;
    });
    columns.push({
      xNm: x,
      widthNm: b.widthNm,
      stackName: stack.name,
      slabs,
    });
    x += b.widthNm;
  }
  return { periodNm: x, columns };
}
