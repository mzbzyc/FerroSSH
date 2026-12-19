import { describe, expect, it } from "vitest";
import {
  comboFromEvent,
  defaultBindingFor,
  displayCombo,
  evalWhen,
  matchBinding,
  normalizeBindings,
  normalizeKeyCombo,
  type KeyContext,
} from "./keybindings";

const keyEvent = (partial: Partial<KeyboardEvent>): KeyboardEvent =>
  partial as KeyboardEvent;

const ctx: KeyContext = {
  terminal: false,
  input: false,
  sftp: false,
  sidebar: false,
  connected: true,
};

describe("normalizeKeyCombo", () => {
  it("小写化并按 ctrl+alt+shift+meta 排序修饰键", () => {
    expect(normalizeKeyCombo("Ctrl+Shift+P")).toBe("ctrl+shift+p");
    expect(normalizeKeyCombo("shift+ctrl+p")).toBe("ctrl+shift+p");
    expect(normalizeKeyCombo("cmd+k")).toBe("meta+k");
  });

  it("归一化别名与特殊键", () => {
    expect(normalizeKeyCombo("Escape")).toBe("esc");
    expect(normalizeKeyCombo("ctrl+Space")).toBe("ctrl+space");
    expect(normalizeKeyCombo("ctrl+=")).toBe("ctrl+=");
  });
});

describe("comboFromEvent", () => {
  it("从键盘事件生成组合串", () => {
    expect(
      comboFromEvent(
        keyEvent({ key: "P", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }),
      ),
    ).toBe("ctrl+shift+p");
    expect(comboFromEvent(keyEvent({ key: "ArrowUp" }))).toBe("up");
    expect(comboFromEvent(keyEvent({ key: "Delete" }))).toBe("del");
    expect(comboFromEvent(keyEvent({ key: "+", ctrlKey: true }))).toBe("ctrl+=");
    expect(comboFromEvent(keyEvent({ key: "_", shiftKey: true }))).toBe("shift+-");
  });

  it("只按修饰键返回空串", () => {
    expect(comboFromEvent(keyEvent({ key: "Control", ctrlKey: true }))).toBe("");
    expect(comboFromEvent(keyEvent({ key: "Shift", shiftKey: true }))).toBe("");
  });
});

describe("evalWhen", () => {
  it("空条件恒真，支持 ! 与 &&", () => {
    expect(evalWhen(undefined, ctx)).toBe(true);
    expect(evalWhen("", ctx)).toBe(true);
    expect(evalWhen("connected", ctx)).toBe(true);
    expect(evalWhen("terminal", ctx)).toBe(false);
    expect(evalWhen("!terminal", ctx)).toBe(true);
    expect(evalWhen("!terminal && connected", ctx)).toBe(true);
    expect(evalWhen("terminal && connected", ctx)).toBe(false);
  });

  it("未知条件为 false（取反后为 true）", () => {
    expect(evalWhen("bogus", ctx)).toBe(false);
    expect(evalWhen("!bogus", ctx)).toBe(true);
  });
});

describe("normalizeBindings", () => {
  it("过滤非法项并规范化键名", () => {
    expect(
      normalizeBindings([
        { key: "Ctrl+Shift+P", command: "view.commandPalette" },
        { key: "", command: "x" },
        { key: "ctrl+k" },
        "bad",
        null,
        { key: "ctrl+k", command: "session.quickOpen", when: "!terminal" },
      ]),
    ).toEqual([
      { key: "ctrl+shift+p", command: "view.commandPalette" },
      { key: "ctrl+k", command: "session.quickOpen", when: "!terminal" },
    ]);
    expect(normalizeBindings("nope")).toEqual([]);
  });
});

describe("matchBinding", () => {
  it("命中默认绑定", () => {
    expect(matchBinding("ctrl+shift+p", ctx, [])?.command).toBe("view.commandPalette");
    expect(matchBinding("ctrl+unknown", ctx, [])).toBeNull();
  });

  it("自定义绑定覆盖默认绑定", () => {
    const hit = matchBinding("ctrl+shift+p", ctx, [
      { key: "ctrl+shift+p", command: "custom.cmd" },
    ]);
    expect(hit?.command).toBe("custom.cmd");
  });

  it("when 不满足时回退到默认绑定", () => {
    const hit = matchBinding("ctrl+k", ctx, [
      { key: "ctrl+k", command: "custom.k", when: "terminal" },
    ]);
    expect(hit?.command).toBe("session.quickOpen");
  });
});

describe("displayCombo / defaultBindingFor", () => {
  it("格式化展示文本", () => {
    expect(displayCombo("ctrl+shift+p")).toBe("Ctrl+Shift+P");
    expect(displayCombo("f1")).toBe("F1");
    expect(displayCombo("ctrl+=")).toBe("Ctrl+=");
    expect(displayCombo("esc")).toBe("Esc");
    expect(displayCombo("ctrl+space")).toBe("Ctrl+Space");
  });

  it("查询命令的默认绑定", () => {
    expect(defaultBindingFor("view.commandPalette")).toEqual({
      key: "ctrl+shift+p",
      command: "view.commandPalette",
    });
    expect(defaultBindingFor("no.such.command")).toBeNull();
  });
});
