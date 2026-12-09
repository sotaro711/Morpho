"use client";

import { Trash2 } from "lucide-react";

import { NumberInput } from "@/components/NumberInput";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  MAX_ORDER_LIMIT,
  blockRaisesNm,
  stackOf,
  type Stack,
  type StepBlock,
  type SteppedConfig,
} from "@/lib/stepped";

type Props = {
  stacks: Stack[];
  value: SteppedConfig;
  onChange: (v: SteppedConfig) => void;
};

/**
 * 横に並べるブロック（多層膜の選択と基板上げ）のビジュアルエディタ。
 *
 * ブロックを断面図そのままの「箱」として横に並べる。箱の幅は実際の幅に比例し、
 * 「上げ」の箱は上にずれて表示される — 見たままが計算される構造になる。
 * 箱をクリックすると上げ/平が切り替わり、ホバーで削除ボタンが出る。
 * 多層膜が複数あるときは、箱の下でブロックごとの多層膜を選ぶ。
 * 「上面を揃える」の間は台座の高さが膜厚の差から決まるので、上げ/平は選べない。
 * ブロックが空の間は平面多層膜として計算される。
 */
export function StepEditor({ stacks, value, onChange }: Props) {
  const multi = stacks.length > 1;
  const raises = blockRaisesNm(stacks, value);
  const patch = (p: Partial<SteppedConfig>) => onChange({ ...value, ...p });

  const updateBlock = (i: number, p: Partial<StepBlock>) =>
    patch({
      blocks: value.blocks.map((b, idx) => (idx === i ? { ...b, ...p } : b)),
    });

  const addBlock = () =>
    patch({
      blocks: [
        ...value.blocks,
        // 多層膜が 1 つなら交互に「上げ」、複数なら多層膜を順に割り当てる
        // (それぞれの典型形に寄せる)
        {
          id: crypto.randomUUID(),
          widthNm: 300,
          raised: !multi && value.blocks.length % 2 === 1,
          stackId: stacks[multi ? value.blocks.length % stacks.length : 0].id,
        },
      ],
    });

  const removeBlock = (i: number) =>
    patch({ blocks: value.blocks.filter((_, idx) => idx !== i) });

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">上げ高さ (nm)</Label>
          <NumberInput
            step={1}
            disabled={value.alignTops}
            value={value.raiseNm}
            onChange={(raiseNm) => patch({ raiseNm })}
            className="w-24"
          />
        </div>
        {multi && (
          <label
            className="flex items-center gap-2 text-xs text-muted-foreground"
            title="膜厚の薄い多層膜のブロックだけ基板を上げて、いちばん厚い多層膜と上面の高さを合わせる"
          >
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={value.alignTops}
              onChange={(e) => patch({ alignTops: e.target.checked })}
            />
            基板を上げて上面を揃える
          </label>
        )}
        {value.blocks.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => patch({ blocks: [] })}
            className="order-last ml-auto text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-4 w-4 text-destructive/70" />
            全て削除
          </Button>
        )}
        {value.blocks.length > 0 && (
          <div
            className="flex items-center gap-2"
            title={`計算に含める回折次数の範囲 (±M、最大 ±${MAX_ORDER_LIMIT})。上げると精度が上がるが、計算時間は基底数 2M+1 のほぼ 3 乗で増える`}
          >
            <Label className="text-xs text-muted-foreground">回折次数 ±</Label>
            <NumberInput
              step={1}
              min={1}
              max={MAX_ORDER_LIMIT}
              value={value.maxOrder}
              onChange={(v) =>
                patch({
                  maxOrder: Math.min(MAX_ORDER_LIMIT, Math.max(1, Math.round(v))),
                })
              }
              className="w-20"
            />
          </div>
        )}
      </div>

      <div className="flex items-end gap-1.5 overflow-x-auto rounded-lg border bg-muted/30 px-3 pb-3 pt-9">
        {value.blocks.map((b, i) => {
          const raised = raises[i] > 0;
          return (
          <div
            key={b.id}
            className={`group relative grid gap-1 ${multi ? "min-w-[6.5rem]" : "min-w-[4.5rem]"}`}
            style={{ flexGrow: b.widthNm, flexBasis: 0 }}
          >
            <button
              type="button"
              disabled={value.alignTops}
              onClick={() => updateBlock(i, { raised: !b.raised })}
              title={
                value.alignTops
                  ? `基板上げ ${Math.round(raises[i] * 100) / 100} nm`
                  : raised
                    ? "クリックで平らに"
                    : "クリックで上げる"
              }
              aria-label={`ブロック${i + 1}(${raised ? "上げ" : "平"})`}
              className={`h-14 w-full truncate rounded-sm border-2 px-1 text-xs text-muted-foreground transition-transform ${
                raised
                  ? "-translate-y-5 border-primary/70 bg-primary/25"
                  : "border-border bg-secondary"
              }`}
            >
              {multi && stackOf(stacks, b.stackId).name}
            </button>
            <button
              type="button"
              onClick={() => removeBlock(i)}
              aria-label={`ブロック${i + 1}を削除`}
              // 箱の上端に少し重ねて置く（離すとホバーが途切れて押せなくなるため）。
              // 上げブロックは箱が 20px 上にずれるので × も同じだけ上げる。
              className={`absolute -right-1.5 z-10 hidden h-5 w-5 items-center justify-center rounded-full border bg-background text-xs leading-none text-muted-foreground shadow-sm group-hover:flex ${
                raised ? "-top-7" : "-top-2"
              }`}
            >
              ×
            </button>
            <NumberInput
              step={10}
              min={1}
              value={b.widthNm}
              onChange={(widthNm) => updateBlock(i, { widthNm })}
              className="h-7 px-1 text-center text-xs"
            />
            {multi && (
              <Select
                value={stackOf(stacks, b.stackId).id}
                onValueChange={(stackId) => updateBlock(i, { stackId })}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={`ブロック${i + 1}の多層膜`}
                  className="w-full px-1.5 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stacks.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name || "（名前なし）"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          );
        })}
        <button
          type="button"
          onClick={addBlock}
          aria-label="ブロックを追加"
          className={`h-14 w-12 shrink-0 rounded-sm border border-dashed text-lg text-muted-foreground hover:bg-secondary ${multi ? "mb-16" : "mb-8"}`}
        >
          ＋
        </button>
      </div>
    </div>
  );
}
