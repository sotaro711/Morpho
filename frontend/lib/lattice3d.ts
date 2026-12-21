/**
 * x, y の 2 方向に周期を持つ構造（3 次元構造）のモデル。
 *
 * 2 つのテンプレートを持つ:
 *   - 球の配列: 正方格子の各点に球が 1 つ基板の上に載る（Mie 共鳴の構造色）
 *     球を樹脂で埋めることもできる（球の隙間と、球の上の一定の厚さ）
 *   - 角柱の段差: 正方格子の各点に角柱（基板上げ）があり、その上に多層膜が成膜される
 *     （stepped.ts の段差を x, y 両方向に有限な矩形にしたもの）
 *
 * RCWA は層ごとに面内一様な厚みが要るので、球は z 方向に N 枚の輪切り（各層に
 * 半径 r(z) の円領域）、角柱の多層膜は stepped.ts と同じ水平スライス（各層に
 * 矩形領域）で表す。断面図はこの計算用スライスと同じ源から作るので、表示される
 * 構造と計算される構造は常に一致する。
 *
 * React に依存しない純粋なモジュールなので "use client" は付けない。
 */

import type {
  EditableLayer,
  LayerDTO,
  SimulationRequest,
} from "@/lib/api/client";
import {
  apiOptics,
  type Medium,
  type Optics,
  type Settings,
} from "@/lib/stack";
import {
  columnProfile,
  filmsThicknessNm,
  materialAt,
  raiseToAlignNm,
  type Slab,
  type Stack,
} from "@/lib/stepped";

export type Template3D = "sphere" | "pillar" | "checker";

/**
 * 基底数（RCWA が保持する逆格子ベクトルの本数）の既定値と上限。S4 は |G| の小さい順に
 * N 本を選ぶので任意の N を指定できる。x, y とも ±M の正方形で取るなら (2M+1)²
 * （9, 25, 49, 81, 121, 169, 225）。上限はバックエンドの NUM_BASIS_LIMIT（225）。
 * 球配列の検証では 81 で 3 桁目まで収束した。計算時間は基底数のほぼ 3 乗。
 */
export const DEFAULT_NUM_BASIS_3D = 49;
export const NUM_BASIS_LIMIT_3D = 225;

export type SphereConfig = {
  /** x 方向の周期。 */
  periodNm: number;
  /** y 方向の周期。 */
  periodYNm: number;
  diameterNm: number;
  /** 球を z 方向に輪切りにする枚数。多いほど球に近いが、小さな円を表すのに高次の基底が要る。 */
  slices: number;
  numBasis: number;
  particle: Medium;
  resin: ResinConfig;
};

/** 球を埋める樹脂。上面は平らで、その上（入射側）は空気。 */
export type ResinConfig = {
  enabled: boolean;
  medium: Medium;
  /** 球の頂点から樹脂の上面までの厚さ。 */
  topNm: number;
};

// 研究スライド「Si 粒子単層配置（Mie 共鳴）による青色発色」の構造。
export const DEFAULT_SPHERE: SphereConfig = {
  periodNm: 160,
  periodYNm: 160,
  diameterNm: 120,
  slices: 20,
  numBasis: DEFAULT_NUM_BASIS_3D,
  particle: { name: "Si", n: 4.0, k: 0.072 },
  resin: { enabled: false, medium: { name: "樹脂", n: 1.5, k: 0 }, topNm: 120 },
};

export type PillarConfig = {
  /** x 方向の周期。 */
  periodNm: number;
  /** y 方向の周期。 */
  periodYNm: number;
  /** 角柱の x 方向の幅。 */
  widthNm: number;
  /** 角柱の y 方向の奥行き。 */
  depthNm: number;
  /** 角柱の高さ（基板上げ）。 */
  raiseNm: number;
  numBasis: number;
};

// 研究スライド「3 次元段差付き多層膜」の構造（上げ高さは 2 次元の段差と同じ λ0/2）。
export const DEFAULT_PILLAR: PillarConfig = {
  periodNm: 600,
  periodYNm: 600,
  widthNm: 300,
  depthNm: 300,
  raiseNm: 235,
  numBasis: DEFAULT_NUM_BASIS_3D,
};

/** 上面の揃え方。pedestal は薄い方の下に基板材料の台座、fill は薄い方の上を材料で埋める。 */
export type CheckerAlign = "none" | "pedestal" | "fill";

export type CheckerConfig = {
  /** タイル 1 枚の x 方向の幅。周期はその 2 倍。 */
  tileNm: number;
  /** タイル 1 枚の y 方向の奥行き。周期はその 2 倍。 */
  tileYNm: number;
  align: CheckerAlign;
  /** fill で上を埋める材料。null なら基板と同じ。 */
  fill: Medium | null;
  numBasis: number;
};

export const DEFAULT_CHECKER: CheckerConfig = {
  tileNm: 300,
  tileYNm: 300,
  align: "none",
  fill: null,
  numBasis: DEFAULT_NUM_BASIS_3D,
};

/** 市松模様の多層膜。必ず 2 つで、先頭（A）が単位胞の左下と右上、次（B）が残りの 2 枚。 */
export type CheckerStacks = Stack[];

export const DEFAULT_CHECKER_STACKS: CheckerStacks = [
  { id: "checker-a", name: "多層膜 A", films: [] },
  { id: "checker-b", name: "多層膜 B", films: [] },
];

/**
 * 断面図の向き。x なら xz 面、y なら yz 面。球と角柱は単位胞の中央（y または x = 周期/2）、
 * 市松模様は左下のタイルの中央を通る面で切る（中央はタイルの境目になるため）。
 */
export type SectionAxis = "x" | "y";

/** 断面図の箱。x0, x1 は断面の面内座標（x または y）、z は基板表面を 0 とする高さ。 */
export type Box = {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  name: string;
} & Optics;

/** 上面図（xy 面）の形。単位胞の左下隅を原点とする nm 座標。 */
export type TopShape =
  | {
      kind: "rect";
      cxNm: number;
      cyNm: number;
      widthNm: number;
      heightNm: number;
      name: string;
      /** 形の中に書く文字と、形を塗り分ける番号（市松模様のタイル用）。 */
      label?: string;
      tone?: number;
      /** 寸法線を付けない（同じ寸法の形が並ぶとき、1 つだけに付ける）。 */
      noDimension?: boolean;
    }
  | {
      kind: "circle";
      cxNm: number;
      cyNm: number;
      radiusNm: number;
      name: string;
    };

/** 立体図の立体。単位胞の左下隅を原点、基板表面を z = 0 とする nm 座標。 */
export type Solid = (
  | {
      kind: "box";
      x0: number;
      x1: number;
      y0: number;
      y1: number;
      z0: number;
      z1: number;
    }
  | { kind: "sphere"; cx: number; cy: number; cz: number; radiusNm: number }
) & {
  name: string;
  /** 中の立体が透けて見えるように描く（球を埋める樹脂）。 */
  translucent?: boolean;
} & Optics;

// 入射媒質は空気に固定（stack.ts の規約と同じ。スライスの背景材料にも使う）。
const AIR: Medium = { name: "空気", n: 1.0, k: 0 };

function sameOptics(a: Optics, b: Optics): boolean {
  return a.materialId
    ? a.materialId === b.materialId
    : !b.materialId && a.n === b.n && a.k === b.k;
}

function airLayer(): LayerDTO {
  return { name: AIR.name, thicknessNm: 0, n: AIR.n, k: AIR.k, regions: [] };
}

function substrateLayer(substrate: Medium): LayerDTO {
  return {
    name: substrate.name,
    thicknessNm: 0,
    ...apiOptics(substrate),
    regions: [],
  };
}

// ---------------- 球の配列 ----------------

/** 球の輪切り（上から順）。z は基板表面からの高さ、radiusNm はスライス中央での半径。 */
export function sphereSlices(
  config: SphereConfig,
): { z0: number; z1: number; radiusNm: number }[] {
  const { diameterNm, slices } = config;
  const r = diameterNm / 2;
  const h = diameterNm / slices;
  return Array.from({ length: slices }, (_, i) => {
    const z1 = diameterNm - i * h;
    const z0 = z1 - h;
    const zMid = (z0 + z1) / 2;
    return {
      z0,
      z1,
      radiusNm: Math.sqrt(Math.max(r * r - (zMid - r) ** 2, 0)),
    };
  });
}

export function toSphereSimulationRequest(
  settings: Settings,
  config: SphereConfig,
  substrate: Medium,
): SimulationRequest {
  const { periodNm, periodYNm, particle, resin } = config;
  const surrounding = resin.enabled ? resin.medium : AIR;
  const layers: LayerDTO[] = [
    airLayer(),
    ...(resin.enabled && resin.topNm > 0
      ? [
          {
            name: resin.medium.name,
            thicknessNm: resin.topNm,
            ...apiOptics(resin.medium),
            regions: [],
          },
        ]
      : []),
    ...sphereSlices(config).map((s, i) => ({
      name: `slice${i}`,
      thicknessNm: s.z1 - s.z0,
      ...apiOptics(surrounding),
      // 周囲と同じ材料の円は置かない（コントラスト 0 の領域があると S4 の解が壊れる）
      regions: sameOptics(particle, surrounding)
        ? []
        : [
            {
              shape: "circle" as const,
              cxNm: periodNm / 2,
              cyNm: periodYNm / 2,
              radiusNm: s.radiusNm,
              ...apiOptics(particle),
            },
          ],
    })),
    substrateLayer(substrate),
  ];
  return {
    ...settings,
    thetaDeg: 0,
    numBasis: config.numBasis,
    periodNm,
    periodYNm,
    layers,
  };
}

/** 上面図: 球の最大断面（赤道）の円。 */
export function sphereTopShapes(config: SphereConfig): TopShape[] {
  return [
    {
      kind: "circle",
      cxNm: config.periodNm / 2,
      cyNm: config.periodYNm / 2,
      radiusNm: config.diameterNm / 2,
      name: config.particle.name,
    },
  ];
}

export function sphereBoxes(
  config: SphereConfig,
  axis: SectionAxis = "x",
): Box[] {
  const period = axis === "x" ? config.periodNm : config.periodYNm;
  const cx = period / 2;
  const { resin } = config;
  return [
    // 樹脂は球の後ろに敷く（箱は並び順に重ねて描かれる）
    ...(resin.enabled
      ? [
          {
            x0: 0,
            x1: period,
            z0: 0,
            z1: config.diameterNm + resin.topNm,
            ...resin.medium,
          },
        ]
      : []),
    ...sphereSlices(config).map((s) => ({
      x0: cx - s.radiusNm,
      x1: cx + s.radiusNm,
      z0: s.z0,
      z1: s.z1,
      ...config.particle,
    })),
  ];
}

/** 立体図: 輪切りではなく本物の球として描く。 */
export function sphereSolids(config: SphereConfig): Solid[] {
  const r = config.diameterNm / 2;
  const { resin } = config;
  return [
    {
      kind: "sphere",
      cx: config.periodNm / 2,
      cy: config.periodYNm / 2,
      cz: r,
      radiusNm: r,
      ...config.particle,
    },
    ...(resin.enabled
      ? [
          {
            kind: "box" as const,
            x0: 0,
            x1: config.periodNm,
            y0: 0,
            y1: config.periodYNm,
            z0: 0,
            z1: config.diameterNm + resin.topNm,
            translucent: true,
            ...resin.medium,
          },
        ]
      : []),
  ];
}

// ---------------- 角柱の段差 ----------------

/** 角柱の列（上げ）と周囲の平らな列。x の範囲は単位胞の中央に角柱を置く。 */
function pillarColumns(
  config: PillarConfig,
  films: EditableLayer[],
  substrate: Medium,
) {
  const x0 = (config.periodNm - config.widthNm) / 2;
  return {
    raised: {
      x0,
      x1: x0 + config.widthNm,
      prof: columnProfile(films, substrate, config.raiseNm),
    },
    flat: { prof: columnProfile(films, substrate, 0) },
  };
}

export function toPillarSimulationRequest(
  settings: Settings,
  config: PillarConfig,
  films: EditableLayer[],
  substrate: Medium,
): SimulationRequest {
  const { raised, flat } = pillarColumns(config, films, substrate);

  // 両方の列の層境界を集めて z 方向のスライスを作る（stepped.ts と同じ）
  const breaks = new Set<number>([0]);
  for (const prof of [raised.prof, flat.prof]) {
    let z = 0;
    for (const slab of prof) {
      z += slab.thicknessNm;
      breaks.add(Math.round(z * 1e6) / 1e6);
    }
  }
  const zs = [...breaks].sort((a, b) => a - b);

  // 各スライスは「平らな列の材料」を背景に、角柱の列の材料を矩形領域として重ねる
  const layers: LayerDTO[] = [airLayer()];
  for (let i = zs.length - 2; i >= 0; i--) {
    const zMid = (zs[i] + zs[i + 1]) / 2;
    const background: Slab = materialAt(flat.prof, zMid) ?? {
      ...AIR,
      thicknessNm: 0,
    };
    const top = materialAt(raised.prof, zMid);
    const regions =
      top && !sameOptics(top, background)
        ? [
            {
              shape: "rect" as const,
              cxNm: config.periodNm / 2,
              cyNm: config.periodYNm / 2,
              widthNm: config.widthNm,
              heightNm: config.depthNm,
              ...apiOptics(top),
            },
          ]
        : [];
    layers.push({
      name: `slice${i}`,
      thicknessNm: zs[i + 1] - zs[i],
      ...apiOptics(background),
      regions,
    });
  }
  layers.push(substrateLayer(substrate));

  return {
    ...settings,
    thetaDeg: 0,
    numBasis: config.numBasis,
    periodNm: config.periodNm,
    periodYNm: config.periodYNm,
    layers,
  };
}

/** 上面図: 角柱の矩形（多層膜は角柱の上に同じ形で載るので輪郭は角柱と同じ）。 */
export function pillarTopShapes(
  config: PillarConfig,
  substrate: Medium,
): TopShape[] {
  return [
    {
      kind: "rect",
      cxNm: config.periodNm / 2,
      cyNm: config.periodYNm / 2,
      widthNm: config.widthNm,
      heightNm: config.depthNm,
      name: `${substrate.name} の角柱`,
    },
  ];
}

export function pillarBoxes(
  config: PillarConfig,
  films: EditableLayer[],
  substrate: Medium,
  axis: SectionAxis = "x",
): Box[] {
  const { raised, flat } = pillarColumns(config, films, substrate);
  // yz 断面では角柱の奥行きと y 方向の周期で切る
  const period = axis === "x" ? config.periodNm : config.periodYNm;
  const size = axis === "x" ? config.widthNm : config.depthNm;
  const x0 = (period - size) / 2;
  const x1 = x0 + size;
  const boxes: Box[] = [];
  const stack = (prof: Slab[], x0: number, x1: number) => {
    let z = 0;
    for (const slab of prof) {
      boxes.push({ x0, x1, z0: z, z1: z + slab.thicknessNm, ...slab });
      z += slab.thicknessNm;
    }
  };
  stack(flat.prof, 0, x0);
  stack(raised.prof, x0, x1);
  stack(flat.prof, x1, period);
  return boxes;
}

/**
 * 立体図: 角柱の上に多層膜を積み、周囲の平らな多層膜は角柱を囲む 4 本の帯で表す
 * （穴あきの板を 1 つの立体にすると描画が面倒なので分ける）。
 */
export function pillarSolids(
  config: PillarConfig,
  films: EditableLayer[],
  substrate: Medium,
): Solid[] {
  const { raised, flat } = pillarColumns(config, films, substrate);
  const { periodNm: px, periodYNm: py, widthNm: w, depthNm: d } = config;
  const x0 = (px - w) / 2;
  const x1 = x0 + w;
  const y0 = (py - d) / 2;
  const y1 = y0 + d;
  const solids: Solid[] = [];
  const stack = (
    prof: Slab[],
    rect: { x0: number; x1: number; y0: number; y1: number },
  ) => {
    let z = 0;
    for (const slab of prof) {
      solids.push({
        kind: "box",
        ...rect,
        z0: z,
        z1: z + slab.thicknessNm,
        ...slab,
      });
      z += slab.thicknessNm;
    }
  };
  // 周囲の帯は x 方向の 2 本を周期いっぱい、y 方向の 2 本を角柱の幅に合わせる
  stack(flat.prof, { x0: 0, x1: px, y0: 0, y1: y0 });
  stack(flat.prof, { x0: 0, x1: px, y0: y1, y1: py });
  stack(flat.prof, { x0: 0, x1: x0, y0, y1 });
  stack(flat.prof, { x0: x1, x1: px, y0, y1 });
  stack(raised.prof, { x0, x1, y0, y1 });
  return solids;
}

// ---------------- 市松模様 ----------------

/** タイルの配置（単位胞は 2×2 枚）。i, j はタイルの列と行、stack は 0 = A, 1 = B。 */
const CHECKER_TILES = [
  { i: 0, j: 0, stack: 0 },
  { i: 1, j: 1, stack: 0 },
  { i: 1, j: 0, stack: 1 },
  { i: 0, j: 1, stack: 1 },
] as const;

/** A, B それぞれの z プロファイル（下から順）。 */
function checkerProfiles(
  config: CheckerConfig,
  stacks: CheckerStacks,
  substrate: Medium,
): [Slab[], Slab[]] {
  const heights = stacks.map(filmsThicknessNm);
  const top = Math.max(...heights);
  const prof = (k: 0 | 1) => {
    const gapNm = raiseToAlignNm(heights[k], top);
    const slabs = columnProfile(
      stacks[k].films,
      substrate,
      config.align === "pedestal" ? gapNm : 0,
    );
    if (config.align === "fill" && gapNm > 0) {
      slabs.push({ ...(config.fill ?? substrate), thicknessNm: gapNm });
    }
    return slabs;
  };
  return [prof(0), prof(1)];
}

function tileRect(config: CheckerConfig, tile: { i: number; j: number }) {
  return {
    x0: tile.i * config.tileNm,
    x1: (tile.i + 1) * config.tileNm,
    y0: tile.j * config.tileYNm,
    y1: (tile.j + 1) * config.tileYNm,
  };
}

export function toCheckerSimulationRequest(
  settings: Settings,
  config: CheckerConfig,
  stacks: CheckerStacks,
  substrate: Medium,
): SimulationRequest {
  const profs = checkerProfiles(config, stacks, substrate);

  const breaks = new Set<number>([0]);
  for (const prof of profs) {
    let z = 0;
    for (const slab of prof) {
      z += slab.thicknessNm;
      breaks.add(Math.round(z * 1e6) / 1e6);
    }
  }
  const zs = [...breaks].sort((a, b) => a - b);

  // 各スライスは B の材料を背景に、A のタイル 2 枚を矩形領域として重ねる。
  // 低い方の多層膜より上は（埋めていなければ）空気なので、材料が無い高さは空気として扱う。
  const air: Slab = { ...AIR, thicknessNm: 0 };
  const layers: LayerDTO[] = [airLayer()];
  for (let i = zs.length - 2; i >= 0; i--) {
    const zMid = (zs[i] + zs[i + 1]) / 2;
    const a = materialAt(profs[0], zMid) ?? air;
    const b = materialAt(profs[1], zMid) ?? air;
    const regions = sameOptics(a, b)
      ? []
      : CHECKER_TILES.filter((t) => t.stack === 0).map((t) => ({
          shape: "rect" as const,
          cxNm: (t.i + 0.5) * config.tileNm,
          cyNm: (t.j + 0.5) * config.tileYNm,
          widthNm: config.tileNm,
          heightNm: config.tileYNm,
          ...apiOptics(a),
        }));
    layers.push({
      name: `slice${i}`,
      thicknessNm: zs[i + 1] - zs[i],
      ...apiOptics(b),
      regions,
    });
  }
  layers.push(substrateLayer(substrate));

  return {
    ...settings,
    thetaDeg: 0,
    numBasis: config.numBasis,
    periodNm: config.tileNm * 2,
    periodYNm: config.tileYNm * 2,
    layers,
  };
}

/** 上面図: タイル 4 枚。寸法線は右上の 1 枚にだけ付ける（周期の寸法線の内側に収まる）。 */
export function checkerTopShapes(
  config: CheckerConfig,
  stacks: CheckerStacks,
): TopShape[] {
  return CHECKER_TILES.map((t) => ({
    kind: "rect",
    cxNm: (t.i + 0.5) * config.tileNm,
    cyNm: (t.j + 0.5) * config.tileYNm,
    widthNm: config.tileNm,
    heightNm: config.tileYNm,
    name: stacks[t.stack].name,
    label: stacks[t.stack].name,
    tone: t.stack,
    noDimension: !(t.i === 1 && t.j === 1),
  }));
}

export function checkerBoxes(
  config: CheckerConfig,
  stacks: CheckerStacks,
  substrate: Medium,
  axis: SectionAxis = "x",
): Box[] {
  const profs = checkerProfiles(config, stacks, substrate);
  // 左下のタイルの中央を通る面なので、どちらの向きでも A → B の順に並ぶ
  const size = axis === "x" ? config.tileNm : config.tileYNm;
  const boxes: Box[] = [];
  profs.forEach((prof, k) => {
    let z = 0;
    for (const slab of prof) {
      boxes.push({
        x0: k * size,
        x1: (k + 1) * size,
        z0: z,
        z1: z + slab.thicknessNm,
        ...slab,
      });
      z += slab.thicknessNm;
    }
  });
  return boxes;
}

export function checkerSolids(
  config: CheckerConfig,
  stacks: CheckerStacks,
  substrate: Medium,
): Solid[] {
  const profs = checkerProfiles(config, stacks, substrate);
  const solids: Solid[] = [];
  for (const tile of CHECKER_TILES) {
    let z = 0;
    for (const slab of profs[tile.stack]) {
      solids.push({
        kind: "box",
        ...tileRect(config, tile),
        z0: z,
        z1: z + slab.thicknessNm,
        ...slab,
      });
      z += slab.thicknessNm;
    }
  }
  return solids;
}
