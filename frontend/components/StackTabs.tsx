"use client";

import { Plus, Trash2 } from "lucide-react";

import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { nextStackName, stackOf, type Stack } from "@/lib/stepped";

type Props = {
  stacks: Stack[];
  activeId: string;
  onSelect: (id: string) => void;
  onChange: (stacks: Stack[]) => void;
  /** 多層膜の数を固定し、追加と削除を出さない（市松模様の A・B）。 */
  fixed?: boolean;
};

/** 多層膜の切替タブ。追加・名前変更・削除もここで行う。 */
export function StackTabs({
  stacks,
  activeId,
  onSelect,
  onChange,
  fixed = false,
}: Props) {
  const active = stackOf(stacks, activeId);

  const add = () => {
    const stack: Stack = {
      id: crypto.randomUUID(),
      name: nextStackName(stacks),
      films: [],
    };
    onChange([...stacks, stack]);
    onSelect(stack.id);
  };

  const remove = () => {
    const rest = stacks.filter((s) => s.id !== active.id);
    onChange(rest);
    onSelect(rest[0].id);
  };

  return (
    <div className="grid gap-3">
      <div role="tablist" aria-label="多層膜" className="flex flex-wrap gap-1">
        {stacks.map((s) => (
          <Button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={s.id === active.id}
            size="sm"
            variant={s.id === active.id ? "default" : "outline"}
            onClick={() => onSelect(s.id)}
          >
            {s.name || "（名前なし）"}
          </Button>
        ))}
        {!fixed && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={add}
            className="text-muted-foreground"
          >
            <Plus className="h-4 w-4" />
            多層膜を追加
          </Button>
        )}
      </div>

      {stacks.length > 1 && (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Field label="多層膜の名前">
              <Input
                value={active.name}
                onChange={(e) =>
                  onChange(
                    stacks.map((s) =>
                      s.id === active.id ? { ...s, name: e.target.value } : s,
                    ),
                  )
                }
              />
            </Field>
          </div>
          {!fixed && (
            <Button
              type="button"
              variant="outline"
              onClick={remove}
              className="text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="h-4 w-4 text-destructive/70" />
              この多層膜を削除
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
