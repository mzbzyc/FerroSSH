import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { downloadDir } from "@tauri-apps/api/path";
import type { ConfigOpenKind, ThemeFile } from "../config";
import { IconReset } from "./Icon";
import { Modal } from "./Modal";
import {
  DEFAULT_SETTINGS,
  MAX_FONT_SIZE,
  MAX_LINE_HEIGHT,
  MAX_RATE_LIMIT_KB,
  MAX_SIDEBAR_WIDTH,
  MIN_FONT_SIZE,
  MIN_LINE_HEIGHT,
  MIN_SIDEBAR_WIDTH,
  SFTP_CONFLICT_OPTIONS,
  TERMINAL_FONT_OPTIONS,
  TERMINAL_SCHEME_OPTIONS,
  THEME_OPTIONS,
  type Settings,
  type TerminalScheme,
  type ThemeMode,
} from "../settings";
import { useI18n, type LanguagePreference } from "../i18n";
import { checkForUpdate, downloadAndInstall, type AvailableUpdate } from "../updater";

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
  const { t } = useI18n();
  if (!show) return null;
  return (
    <button type="button" className="settings-reset" title={t("settings.resetTitle")} onClick={onReset}>
      <IconReset size={13} />
    </button>
  );
}

type SettingsCategory = "appearance" | "terminal" | "sftp" | "config";

const SETTINGS_CATEGORIES: {
  id: SettingsCategory;
  labelKey:
    | "settings.categoryAppearance"
    | "settings.categoryTerminal"
    | "settings.categorySftp"
    | "settings.categoryConfig";
}[] = [
  { id: "appearance", labelKey: "settings.categoryAppearance" },
  { id: "terminal", labelKey: "settings.categoryTerminal" },
  { id: "sftp", labelKey: "settings.categorySftp" },
  { id: "config", labelKey: "settings.categoryConfig" },
];

const LANGUAGE_OPTIONS: {
  id: LanguagePreference;
  labelKey: "settings.languageSystem" | "settings.languageZh" | "settings.languageEn";
}[] = [
  { id: "system", labelKey: "settings.languageSystem" },
  { id: "zh-CN", labelKey: "settings.languageZh" },
  { id: "en-US", labelKey: "settings.languageEn" },
];

const SCHEME_LABEL_KEYS: Record<string, "settings.schemeMidnight" | "settings.schemeDaylight"> = {
  midnight: "settings.schemeMidnight",
  daylight: "settings.schemeDaylight",
};

const CONFLICT_LABEL_KEYS: Record<string, "settings.conflictAsk" | "settings.conflictOverwrite" | "settings.conflictSkip" | "settings.conflictRename"> = {
  ask: "settings.conflictAsk",
  overwrite: "settings.conflictOverwrite",
  skip: "settings.conflictSkip",
  rename: "settings.conflictRename",
};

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
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SettingsCategory>("appearance");
  const [updateStatus, setUpdateStatus] = useState<
    "idle" | "checking" | "uptodate" | "available" | "downloading" | "done" | "error"
  >("idle");
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdate | null>(null);
  const isPresetFont = TERMINAL_FONT_OPTIONS.some(
    (option) => option.value === settings.terminalFontFamily,
  );
  const [customFont, setCustomFont] = useState(!isPresetFont);
  const showCustomFont = customFont || !isPresetFont;
  const q = query.trim().toLowerCase();
  /** 搜索时跨分类展示命中项；未搜索时只显示当前分类 */
  const inCategory = (cat: SettingsCategory) => !!q || category === cat;
  const show = (...texts: string[]) => !q || texts.join(" ").toLowerCase().includes(q);
  const visible = (...texts: string[]) => texts.some((text) => show(text));

  const runUpdateCheck = async () => {
    setUpdateStatus("checking");
    setUpdateMessage(null);
    setAvailableUpdate(null);
    try {
      const result = await checkForUpdate();
      if (result.update) {
        setAvailableUpdate(result.update);
        setUpdateStatus("available");
        setUpdateMessage(
          t("settings.updateAvailable", {
            version: result.update.version,
            current: result.currentVersion,
          }),
        );
      } else {
        setUpdateStatus("uptodate");
        setUpdateMessage(t("settings.updateUpToDate", { version: result.currentVersion }));
      }
    } catch (err) {
      setUpdateStatus("error");
      setUpdateMessage(t("settings.updateFailed", { error: String(err) }));
    }
  };

  const runUpdateInstall = async () => {
    if (!availableUpdate) return;
    setUpdateStatus("downloading");
    setUpdateMessage(t("settings.updateDownloading"));
    try {
      await downloadAndInstall(availableUpdate.update);
      setUpdateStatus("done");
      setUpdateMessage(t("settings.updateDownloaded"));
    } catch (err) {
      setUpdateStatus("error");
      setUpdateMessage(t("settings.updateInstallFailed", { error: String(err) }));
    }
  };

  const pickDownloadDir = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: t("settings.selectDownloadDir"),
      });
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

  const showAppearance =
    inCategory("appearance") &&
    visible(
      t("settings.categoryAppearance"),
      t("settings.theme"),
      "theme",
      t("settings.customTheme"),
      t("settings.terminalScheme"),
      "terminal",
      t("settings.sidebarWidth"),
      "sidebar",
      "width",
      t("settings.language"),
      "language",
      "语言",
    );
  const showTerminal =
    inCategory("terminal") &&
    visible(
      t("settings.categoryTerminal"),
      t("settings.fontSize"),
      t("settings.fontFamily"),
      "font",
      "fontsize",
      "fontfamily",
      t("settings.lineHeight"),
      "lineheight",
    );
  const showSftp =
    inCategory("sftp") &&
    visible(
      "sftp",
      t("settings.categorySftp"),
      t("settings.downloadMode"),
      "download",
      t("settings.showHidden"),
      t("settings.dualPane"),
      "dualpane",
      "showhidden",
      t("settings.conflict"),
      "conflict",
      t("settings.rateLimit"),
      "rate",
      "limit",
      t("settings.downloadDir"),
      "downloaddir",
    );
  const showConfig =
    inCategory("config") &&
    visible(
      t("settings.categoryConfig"),
      "config",
      "settings.json",
      "keybindings",
      t("settings.openKeybindings"),
      "tasks",
      "themes",
      t("settings.themesDir"),
      t("settings.reloadConfig"),
    );

  return (
    <Modal onClose={onClose} className="settings-modal">
        <div className="settings-head">
          <h2>{t("settings.title")}</h2>
          <input
            className="settings-search"
            placeholder={t("settings.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="settings-path" title={configDir}>
          {t("settings.configDir")}
          <span className="mono">{configDir}</span>
          {portable && <span className="badge portable">{t("settings.portable")}</span>}
          <button
            type="button"
            className="btn-ghost small"
            onClick={() => onOpenConfig("settings")}
          >
            {t("settings.editJson")}
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t("settings.navLabel")}>
            {SETTINGS_CATEGORIES.map((cat) => {
              const active = !q && category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  className={`settings-nav-btn ${active ? "active" : ""}`}
                  onClick={() => {
                    setCategory(cat.id);
                    setQuery("");
                  }}
                >
                  {t(cat.labelKey)}
                </button>
              );
            })}
          </nav>
          <div className="settings-content">
            {showAppearance && (
          <div className="settings-section">
            <div className="settings-title">{t("settings.categoryAppearance")}</div>
            {show(t("settings.theme"), "theme") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.theme")}</span>
                <div className="seg-group" role="group" aria-label={t("settings.themeModeLabel")}>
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
                      {opt.id === "dark"
                        ? t("status.themeDark")
                        : opt.id === "light"
                          ? t("status.themeLight")
                          : t("settings.languageSystem")}
                    </button>
                  ))}
                </div>
                <ResetButton
                  show={settings.theme !== DEFAULT_SETTINGS.theme || !!settings.customTheme}
                  onReset={() => onChange({ theme: DEFAULT_SETTINGS.theme, customTheme: "" })}
                />
              </div>
            )}
            {show(t("settings.customTheme"), "themes", "customtheme") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.customTheme")}</span>
                <select
                  className="settings-select"
                  value={settings.customTheme}
                  onChange={(e) => onChange({ customTheme: e.target.value })}
                >
                  <option value="">{t("settings.customThemeBuiltin")}</option>
                  {customThemes.map((theme) => (
                    <option key={theme.id} value={theme.id}>
                      {theme.name} ({theme.base === "light" ? t("status.themeLight") : t("status.themeDark")})
                    </option>
                  ))}
                  {brokenThemes.map((theme) => (
                    <option key={theme.id} value={theme.id} disabled>
                      {t("settings.customThemeInvalid", { name: theme.name, error: theme.error ?? "" })}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn-ghost small" onClick={onImportTheme}>
                  {t("settings.customThemeImport")}
                </button>
                {activeCustom && !activeCustom.error && (
                  <button
                    type="button"
                    className="btn-ghost small"
                    title={t("settings.customThemeDelete")}
                    onClick={() => onDeleteTheme(activeCustom.id)}
                  >
                    {t("common.delete")}
                  </button>
                )}
                <ResetButton
                  show={!!settings.customTheme}
                  onReset={() => onChange({ customTheme: "" })}
                />
              </div>
            )}
            {show(t("settings.terminalScheme"), "terminalscheme", "scheme") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.terminalScheme")}</span>
                <select
                  className="settings-select"
                  value={settings.terminalScheme}
                  onChange={(e) =>
                    onChange({ terminalScheme: e.target.value as TerminalScheme })
                  }
                >
                  {TERMINAL_SCHEME_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.id === "auto"
                        ? t("status.schemeAuto")
                        : SCHEME_LABEL_KEYS[opt.id]
                          ? t(SCHEME_LABEL_KEYS[opt.id])
                          : opt.label}
                    </option>
                  ))}
                </select>
                <ResetButton
                  show={settings.terminalScheme !== DEFAULT_SETTINGS.terminalScheme}
                  onReset={() => onChange({ terminalScheme: DEFAULT_SETTINGS.terminalScheme })}
                />
              </div>
            )}
            {show(t("settings.language"), "language", "语言") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.language")}</span>
                <div className="seg-group" role="group" aria-label={t("settings.language")}>
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`seg-btn ${settings.language === opt.id ? "active" : ""}`}
                      aria-pressed={settings.language === opt.id}
                      onClick={() => onChange({ language: opt.id })}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
                <ResetButton
                  show={settings.language !== DEFAULT_SETTINGS.language}
                  onReset={() => onChange({ language: DEFAULT_SETTINGS.language })}
                />
              </div>
            )}
            {show(t("settings.sidebarWidth"), "sidebar", "宽度") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.sidebarWidth")}</span>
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

        {showTerminal && (
          <div className="settings-section">
            <div className="settings-title">{t("settings.categoryTerminal")}</div>
            {show(t("settings.fontSize"), "fontsize", "font") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.fontSize")}</span>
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
            {show(t("settings.fontFamily"), "fontfamily", "font") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.fontFamily")}</span>
                <div className="settings-font">
                  <select
                    value={showCustomFont ? "__custom__" : settings.terminalFontFamily}
                    onChange={(e) => {
                      if (e.target.value === "__custom__") {
                        setCustomFont(true);
                        return;
                      }
                      setCustomFont(false);
                      onChange({ terminalFontFamily: e.target.value });
                    }}
                  >
                    {TERMINAL_FONT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.value === "" ? t("settings.fontDefault") : option.label}
                      </option>
                    ))}
                    <option value="__custom__">{t("settings.fontCustom")}</option>
                  </select>
                  {showCustomFont && (
                    <input
                      className="settings-input"
                      placeholder={t("settings.fontPlaceholder")}
                      value={settings.terminalFontFamily}
                      onChange={(e) => onChange({ terminalFontFamily: e.target.value })}
                    />
                  )}
                </div>
                <ResetButton
                  show={settings.terminalFontFamily !== DEFAULT_SETTINGS.terminalFontFamily}
                  onReset={() => {
                    setCustomFont(false);
                    onChange({ terminalFontFamily: DEFAULT_SETTINGS.terminalFontFamily });
                  }}
                />
              </div>
            )}
            {show(t("settings.lineHeight"), "lineheight") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.lineHeight")}</span>
                <div className="settings-font">
                  <input
                    type="range"
                    min={MIN_LINE_HEIGHT}
                    max={MAX_LINE_HEIGHT}
                    step={0.05}
                    value={settings.terminalLineHeight}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      onChange({
                        terminalLineHeight: Number.isFinite(value)
                          ? value
                          : DEFAULT_SETTINGS.terminalLineHeight,
                      });
                    }}
                  />
                  <span className="mono settings-font-value">
                    {settings.terminalLineHeight.toFixed(2)}
                  </span>
                </div>
                <ResetButton
                  show={settings.terminalLineHeight !== DEFAULT_SETTINGS.terminalLineHeight}
                  onReset={() =>
                    onChange({ terminalLineHeight: DEFAULT_SETTINGS.terminalLineHeight })
                  }
                />
              </div>
            )}
          </div>
        )}

        {showSftp && (
          <div className="settings-section">
            <div className="settings-title">{t("settings.categorySftp")}</div>
            {show(t("settings.downloadMode"), "downloadmode") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.downloadMode")}</span>
                <div className="seg-group" role="group" aria-label={t("settings.downloadModeLabel")}>
                  <button
                    type="button"
                    className={`seg-btn ${settings.downloadMode === "ask" ? "active" : ""}`}
                    aria-pressed={settings.downloadMode === "ask"}
                    onClick={() => onChange({ downloadMode: "ask" })}
                  >
                    {t("settings.downloadAsk")}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${settings.downloadMode === "dir" ? "active" : ""}`}
                    aria-pressed={settings.downloadMode === "dir"}
                    onClick={() => onChange({ downloadMode: "dir" })}
                  >
                    {t("settings.downloadDir")}
                  </button>
                </div>
                <ResetButton
                  show={settings.downloadMode !== DEFAULT_SETTINGS.downloadMode}
                  onReset={() => onChange({ downloadMode: DEFAULT_SETTINGS.downloadMode })}
                />
              </div>
            )}
            {show(t("settings.conflict"), "conflict") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.conflict")}</span>
                <div className="seg-group" role="group" aria-label={t("settings.conflictLabel")}>
                  {SFTP_CONFLICT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`seg-btn ${
                        settings.sftpConflictPolicy === opt.id ? "active" : ""
                      }`}
                      aria-pressed={settings.sftpConflictPolicy === opt.id}
                      onClick={() => onChange({ sftpConflictPolicy: opt.id })}
                    >
                      {CONFLICT_LABEL_KEYS[opt.id] ? t(CONFLICT_LABEL_KEYS[opt.id]) : opt.label}
                    </button>
                  ))}
                </div>
                <ResetButton
                  show={settings.sftpConflictPolicy !== DEFAULT_SETTINGS.sftpConflictPolicy}
                  onReset={() =>
                    onChange({ sftpConflictPolicy: DEFAULT_SETTINGS.sftpConflictPolicy })
                  }
                />
              </div>
            )}
            {show(t("settings.rateLimit"), "rate", "limit") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.rateLimit")}</span>
                <div className="settings-dir">
                  <input
                    className="settings-input"
                    type="number"
                    min={0}
                    max={MAX_RATE_LIMIT_KB}
                    step={64}
                    value={settings.sftpRateLimitKB}
                    placeholder={t("settings.rateLimitPlaceholder")}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      onChange({
                        sftpRateLimitKB: Number.isFinite(next)
                          ? Math.min(MAX_RATE_LIMIT_KB, Math.max(0, Math.round(next)))
                          : 0,
                      });
                    }}
                  />
                  <span className="settings-unit">{t("settings.rateLimitUnit")}</span>
                </div>
                <ResetButton
                  show={settings.sftpRateLimitKB !== DEFAULT_SETTINGS.sftpRateLimitKB}
                  onReset={() =>
                    onChange({ sftpRateLimitKB: DEFAULT_SETTINGS.sftpRateLimitKB })
                  }
                />
              </div>
            )}
            {show(t("settings.downloadDirLabel"), "downloaddir") && (
              <div className="settings-row">
                <span className="settings-label">{t("settings.downloadDirLabel")}</span>
                <div className="settings-dir">
                  <input
                    className="settings-input"
                    value={settings.downloadDir}
                    placeholder={t("settings.downloadDirPlaceholder")}
                    onChange={(e) => onChange({ downloadDir: e.target.value })}
                  />
                  <button type="button" className="btn-ghost small" onClick={() => void pickDownloadDir()}>
                    {t("common.browse")}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost small"
                    onClick={() => void useSystemDownloadDir()}
                  >
                    {t("settings.systemDownloadDir")}
                  </button>
                </div>
                <ResetButton
                  show={settings.downloadDir !== DEFAULT_SETTINGS.downloadDir}
                  onReset={() => onChange({ downloadDir: DEFAULT_SETTINGS.downloadDir })}
                />
              </div>
            )}
            {show(t("settings.showHidden"), "showhidden", "sftp") && (
              <div className="settings-row">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.sftpShowHidden}
                    onChange={(e) => onChange({ sftpShowHidden: e.target.checked })}
                  />
                  <span>{t("settings.showHidden")}</span>
                </label>
                <ResetButton
                  show={settings.sftpShowHidden !== DEFAULT_SETTINGS.sftpShowHidden}
                  onReset={() => onChange({ sftpShowHidden: DEFAULT_SETTINGS.sftpShowHidden })}
                />
              </div>
            )}
            {show(t("settings.dualPane"), "dualpane", "sftp") && (
              <div className="settings-row">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.sftpDualPane}
                    onChange={(e) => onChange({ sftpDualPane: e.target.checked })}
                  />
                  <span>{t("settings.dualPane")}</span>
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
            <div className="settings-title">{t("settings.configTitle")}</div>
            <div className="settings-row settings-links">
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("settings")}>
                {t("settings.openSettingsJson")}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("keybindings")}>
                {t("settings.openKeybindingsJson")}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("tasks")}>
                {t("settings.openTasksJson")}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("themes")}>
                {t("settings.themesDir")}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("workspaces")}>
                {t("settings.workspacesDir")}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => onOpenConfig("dir")}>
                {t("settings.openConfigDir")}
              </button>
              <button type="button" className="btn-ghost small" onClick={onOpenKeybindings}>
                {t("settings.openKeybindings")}
              </button>
              <button type="button" className="btn-ghost small" onClick={onReloadConfig}>
                {t("settings.reloadConfig")}
              </button>
            </div>
            <div className="settings-row settings-update">
              <span className="settings-label">{t("settings.update")}</span>
              <div className="settings-update-actions">
                <button
                  type="button"
                  className="btn-ghost small"
                  disabled={updateStatus === "checking" || updateStatus === "downloading"}
                  onClick={() => void runUpdateCheck()}
                >
                  {updateStatus === "checking"
                    ? t("settings.updateChecking")
                    : t("settings.updateCheck")}
                </button>
                {availableUpdate && updateStatus !== "downloading" && updateStatus !== "done" && (
                  <button
                    type="button"
                    className="btn-primary small"
                    onClick={() => void runUpdateInstall()}
                  >
                    {t("settings.updateDownload")}
                  </button>
                )}
              </div>
              {updateMessage && (
                <div className={`settings-update-msg ${updateStatus === "error" ? "error" : ""}`}>
                  {updateMessage}
                </div>
              )}
              <div className="settings-note">{t("settings.updateRelaunchHint")}</div>
            </div>
            <div className="settings-note">
              {t("settings.configNote")}
              <code> ferrossh-data</code>
              {t("settings.configNoteSuffix")}
            </div>
          </div>
        )}

          </div>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onChange({ ...DEFAULT_SETTINGS })}
          >
            {t("settings.restoreDefaults")}
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            {t("common.done")}
          </button>
        </div>
    </Modal>
  );
}
