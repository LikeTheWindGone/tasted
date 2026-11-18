import * as vscode from 'vscode';
import { inputText, pickOne, required } from './ui';

/**
 * 提示用户输入或浏览选择目录，返回用户输入的原始值
 * （可能包含 ${workspaceFolder} 或 ~，由调用方解析）。
 */
export async function promptDirectory(
  title: string,
  current: string,
  resolvedCurrent: string,
): Promise<string | undefined> {
  const mode = await pickOne(
    [
      { label: 'Enter path…', value: 'input' as const },
      { label: 'Browse folders…', value: 'browse' as const },
    ],
    {
      title,
      placeHolder: `Current: ${current}`,
    },
  );
  if (!mode) {
    return undefined;
  }

  if (mode.value === 'browse') {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: false,
      canSelectFolders: true,
      defaultUri: vscode.Uri.file(resolvedCurrent),
      openLabel: 'Select folder',
      title,
    });
    return picked?.[0]?.fsPath;
  }

  const value = await inputText({
    title,
    prompt: 'Directory path. Supports ${workspaceFolder} and ~',
    value: current,
    validate: required('Directory'),
  });
  return value === undefined ? undefined : value.trim();
}
