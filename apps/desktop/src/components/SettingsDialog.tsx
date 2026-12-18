import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { downloadDir } from "@tauri-apps/api/path";
import type { ConfigOpenKind, ThemeFile } from "../config";
import {
  DEFAULT_SETTINGS,
  MAX_FONT_SIZE,
  MAX_SIDEBAR_WIDTH,
  MIN_FONT_SIZE,
  MIN_SIDEBAR_WIDTH,
  TERMINAL_SCHEME_OPTIONS,
  THEME_OPTIONS,
  type Settings,
  type TerminalScheme,
  type ThemeMode,
} from "../settings";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
  themes: ThemeFile[];
  configDir: string;
  portable: boolean;
  onImportTheme: () => void;
  onDeleteTheme: (id: string) => void;
  onOpenConfig: (kind: ConfigOpenKind) => void;
  onOpenKeybindings: () => void;
  onReloadConfig: () => void;
}

function ResetButton({ show, onReset }: { show: boolean; onReset: () => void }) {
  if (!show) return null;
  return (
    <button type="button" className="settings-reset" title="恢复默认值" onClick={onReset}>
      ↺
    </button>
  );
}

/**
 * 设置弹窗（仿 VS Code）：搜索、已修改标记与单项重置、自定义主题、在 JSON 中编辑。
 * 改动即时生效并写入 `settings.json`。
 */
export function SettingsDialog({
  settings,
  onChange,
  onClose,
  themes,
  configDir,
  portable,
  onImportTheme,
  onDeleteTheme,
  onOpenConfig,
  onOpenKeybindings,
  onReloadConfig,
}: Props) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const show = (...texts: string[]) => !q || texts.join(" ").toLowerCase().includes(q);
  const visible = (...texts: string[]) => texts.some((text) => show(text));

  const pickDownloadDir = async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: "选择下载目录" });
      if (typeof picked === "string" && picked) {
        onChange({ downloadDir: picked });
      }
    } catch {
      /* ignore */
    }
  };

  const useSystemDownloadDir = async () => {
    try {
      const dir = await downloadDir();
      if (dir) onChange({ downloadDir: dir });
    } catch {
      onChange({ downloadDir: "" });
    }
  };

  const customThemes = themes.filter((theme) => !theme.error);
  const brokenThemes = themes.filter((theme) => theme.error);
  const activeCustom = themes.find((theme) => theme.id === settings.customTheme);

  const showAppearance = visible(
    "外观",
    "主题",
    "theme",
    "自定义主题",
    "终端配色",
    "terminal",
    "字体",
    "font",
    "侧栏",
    "sidebar",
    "宽度",
  );
  const showSftp = visible(
    "sftp",
    "下载",
    "download",
    "隐藏文件",
    "双栏",
    "dualpane",
    "showhidden",
  );
  const showConfig = visible(
    "配置",
    "config",
    "settings.json",
    "keybindings",
    "快捷键",
    "tasks",
    "themes",
    "目录",
    "重新加载",
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <h2>设置</h2>
          <input
            className="settings-search"
            placeholder="搜索设置…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="settings-path" title={configDir}>
          配置文件目录：<span className="mono">{configDir}</span>
          {portable && <span className="badge portable">便携模式</span>}
          <button
            type="button"
            className="btn-ghost small"
            onClick={() => onOpenConfig("settings")}
          >
            在 settings.json 中编辑
          </button>
        </div>

        {showAppearance && (
          <div className="settings-section">
            <div className="settings-title">外观</div>
            {show("主题", "theme", "深色", "浅色", "跟随系统") && (
              <div className="settings-row">
                <span className="settings-label">主题</span>
                <div className="seg-group" role="group" aria-label="主题模式">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`seg-btn ${
                        !settings.customTheme && settings.theme === opt.id ? "active" : ""
                      }`}
                      aria-pressed={!settings.customTheme && settings.theme === opt.id}
                      onClick={() => onChange({ theme: opt.id as ThemeMode, customTheme: "" })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <ResetButton
                  show={settings.theme !== DEFAULT_SETTINGS.theme || !!settings.customTheme}
                  onReset={() => onChange({ theme: DEFAULT_SETTINGS.theme, customTheme: "" })}
                />
              </div>
            )}
            {show("自定义主题", "themes", "导入主题", "customtheme") && (
              <div className="settings-row">
                <span className="settings-label">自定义主题</span>
                <select
                  className="settings-select"
                  value={settings.customTheme}
                  onChange={(e) => onChange({ customTheme: e.target.value })}
                >
                  <option value="">内置主题（使用上方模式）</option>
                  {customThemes.map((theme) => (
                    <option key={theme.id} value={theme.id}>
                      {theme.name}（{theme.base === "light" ? "浅色" : "深色"}）
                    </option>
                  ))}
                  {brokenThemes.map((theme) => (
                    <option key={theme.id} value={theme.id} disabled>
                      {theme.name}（文件有误：{theme.error}）
                    </option>
                  ))}
                </select>
                <button type="button" className="btn-ghost small" onClick={onImportTheme}>
                  导入主题…
                </button>
                {activeCustom && !activeCustom.error && (
                  <button
                    type="button"
                    className="btn-ghost small"
                    title="删除当前自定义主题文件"
                    onClick={() => onDeleteTheme(activeCustom.id)}
                  >
                    删除
                  </button>
                )}
                <ResetButton
                  show={!!settings.customTheme}
                  onReset={() => onChange({ customTheme: "" })}
                />
              </div>
            )}
            {show("终端配色", "terminalscheme", "scheme") && (
              <div className="settings-row">
                <span className="settings-label">终端配色</span>
                <select
                  className="settings-select"
                  value={settings.terminalScheme}
                  onChange={(e) =>
                    onChange({ terminalScheme: e.target.value as TerminalScheme })
                  }
                >
                  {TERMINAL_SCHEME_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ResetButton
                  show={settings.terminalScheme !== DEFAULT_SETTINGS.terminalScheme}
                  onReset={() => onChange({ terminalScheme: DEFAULT_SETTINGS.terminalScheme })}
                />
              </div>
            )}
            {show("终端字体", "字体大小", "fontsize", "font") && (
              <div className="settings-row">
                <span className="settings-label">终端字体大小</span>
                <div className="settings-font">
                  <input
                    type="range"
                    min={MIN_FONT_SIZE}
                    max={MAX_FONT_SIZE}
                    step={1}
                    value={settings.terminalFontSize}
                    onChange={(e) =>
                      onChange({ terminalFontSize: Number(e.target.value) || 14 })
                    }
                  />
                  <span className="mono settings-font-value">{settings.terminalFontSize}px</span>
                  <button
                    type="button"
                    className="btn-ghost small"
                    onClick={() =>
                      onChange({ terminalFontSize: Math.max(MIN_FONT_SIZE, settings.terminalFontSize - 1) })
                    }
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    className="btn-ghost small"
                    onClick={() =>
                      onChange({ terminalFontSize: Math.min(MAX_FONT_SIZE, settings.terminalFontSize + 1) })
                    }
                  >
                    A+
                  </button>
                </div>
                <ResetButton
                  show={settings.terminalFontSize !== DEFAULT_SETTINGS.terminalFontSize}
                  onReset={() =>
                    onChange({ terminalFontSize: DEFAULT_SETTINGS.terminalFontSize })
                  }
                />
              </div>
            )}
            {show("侧栏宽度", "侧栏", "sidebar", "宽度") && (
              <div className="settings-row">
                <span className="settings-label">侧栏宽度</span>
                <div className="settings-font">
                  <input
                    type="range"
                    min={MIN_SIDEBAR_WIDTH}
                    max={MAX_SIDEBAR_WIDTH}
                    step={4}
                    value={settings.sidebarWidth}
                    onChange={(e) =>
                      onChange({
                        sidebarWidth: Math.min(
                          MAX_SIDEBAR_WIDTH,
                          Math.max(
                            MIN_SIDEBAR_WIDTH,
                            Number(e.target.value) || DEFAULT_SETTINGS.sidebarWidth,
                          ),
                        ),
                      })
                    }
                  />
                  <span className="mono settings-font-value">{settings.sidebarWidth}px</span>
                </div>
                <ResetButton
                  show={settings.sidebarWidth !== DEFAULT_SETTINGS.sidebarWidth}
                  onReset={() => onChange({ sidebarWidth: DEFAULT_SETTINGS.sidebarWidth })}
                />
              </div>
            )}
          </div>
        )}

        {showSftp && (
          <div className="settings-section">
            <div className="settings-title">SFTP 与下载</div>
            {show("双击文件", "下载方式", "downloadmode") && (
              <div className="settings-row">
                <span className="settings-label">双击文件</span>
                <div className="seg-group" role="group" aria-label="双击文件下载方式">
                  <button
                    type="button"
                    className={`seg-btn ${settings.downloadMode === "ask" ? "active" : ""}`}
                    aria-pressed={settings.downloadMode === "ask"}
                    onClick={() => onChange({ downloadMode: "ask" })}
                  >
                    每次询问（另存为）
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${settings.downloadMode === "dir" ? "active" : ""}`}
                    aria-pressed={settings.downloadMode === "dir"}
                    onClick={() => onChange({ downloadMode: "dir" })}
                  >
                    直接下载到目录
                  </button>
                </div>
                <ResetButton
                  show={settings.downloadMode !== DEFAULT_SETTINGS.downloadMode}
                  onReset={() => onChange({ downloadMode: DEFAULT_SETTINGS.downloadMode })}
                />
              </div>
            )}
            {show("下载目录", "downloaddir") && (
              <div className="settings-row">
                <span className="settings-label">下载目录</span>
                <div className="settings-dir">
                  <input
                    className="settings-input"
                    value={settings.downloadDir}
                    placeholder="留空使用系统下载目录"
                    onChange={(e) => onChange({ downloadDir: e.target.value })}
                  />
                  <button type="button" className="btn-ghost small" onClick={() => void pickDownloadDir()}>
                    选择…
                  </button>
                  <button
                    type="button"
                    className="btn-ghost small"
                    onClick={() => void useSystemDownloadDir()}
                  >
                    系统下载目录
                  </button>
                </div>
                <ResetButton
                  show={settings.downloadDir !== DEFAULT_SETTINGS.downloadDir}
                  onReset={() => onChange({ downloadDir: DEFAULT_SETTINGS.downloadDir })}
                />
              </div>
            )}
            {show("隐藏文件", "showhidden", "sftp") && (
              <div className="settings-row">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.sftpShowHidden}
                    onChange={(e) => onChange({ sftpShowHidden: e.target.checked })}
                  />
                  <span>SFTP 列表显示隐藏文件（. 开头）</span>
                </label>
                <ResetButton
                  show={settings.sftpShowHidden !== DEFAULT_SETTINGS.sftpShowHidden}
                  onReset={() => onChange({ sftpShowHidden: DEFAULT_SETTINGS.sftpShowHidden })}
                />
              </div>
            )}
            {show("双栏", "dualpane", "sftp") && (
              <div className="settings-row">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.sftpDualPane}
                    onChange={(e) => onChange({ sftpDualPane: e.target.checked })}
                  />
                  <span>SFTP 双栏视图（左侧本地文件，右侧远端文件）</span>
                </label>
                <ResetButton
                  show={settings.sftpDualPane !== DEFAULT_SETTINGS.sftpDualPane}
                  onReset={() => onChange({ sftpDualPane: DEFAULT_SETTINGS.sftpDualPane })}
                />
              </div>
            )}
          </div>
        )}

        {showConfig && (
          <div className="settings-section">
            <div className="settings-title">配置文件与快捷键</div>
            <div className="settings-row settings-links">
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("settings")}>
                打开 settings.json
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("keybindings")}>
                打开 keybindings.json
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("tasks")}>
                打开 tasks.json
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("themes")}>
                主题文件夹
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("workspaces")}>
                工作区文件夹
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("dir")}>
                打开配置目录
              </button>
              <button type="button" className="btn-ghost small" onClick={onOpenKeybindings}>
                键盘快捷方式…
              </button>
              <button type="button" className="btn-ghost small" onClick={onReloadConfig}>
                重新加载配置
              </button>
            </div>
            <div className="settings-note">
              所有配置均以文件形式保存在配置目录中，手工修改并保存后自动生效（约 1 秒内热加载）。
              密码与私钥口令只保存在系统钥匙串，不会写入这些文件。便携模式：在程序同目录创建
              <code> ferrossh-data</code> 文件夹即可让配置随程序目录携带。
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onChange({ ...DEFAULT_SETTINGS })}
          >
            恢复默认
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
