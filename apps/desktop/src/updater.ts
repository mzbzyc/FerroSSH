import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

/** 检测到的新版本信息（含用于下载安装的 Update 句柄） */
export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
  update: Update;
}

export interface UpdateCheckResult {
  currentVersion: string;
  update: AvailableUpdate | null;
}

/**
 * 检查更新：读取 tauri.conf.json 的 `plugins.updater` 端点与公钥。
 * 无新版本时返回 `update: null`；网络 / 签名配置错误由调用方捕获展示。
 */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  let currentVersion = "";
  try {
    currentVersion = await getVersion();
  } catch {
    currentVersion = "";
  }
  const update = await check();
  if (!update) {
    return { currentVersion: currentVersion || "0.1.0", update: null };
  }
  return {
    currentVersion: currentVersion || update.currentVersion,
    update: {
      version: update.version,
      currentVersion: update.currentVersion,
      notes: update.body ?? null,
      date: update.date ?? null,
      update,
    },
  };
}

/** 下载并安装更新，完成后自动重启应用（Tauri process 插件） */
export async function downloadAndInstall(
  update: Update,
  onProgress?: (downloaded: number, total: number | null) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? null;
    } else if (event.event === "Progress") {
      downloaded += event.data.chunkLength;
      onProgress?.(downloaded, total);
    }
  });
  await relaunch();
}
