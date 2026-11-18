import * as vscode from 'vscode';

export async function inputText(options: {
  title?: string;
  prompt?: string;
  value?: string;
  placeHolder?: string;
  password?: boolean;
  validate?: (value: string) => string | undefined;
}): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: options.title,
    prompt: options.prompt,
    value: options.value ?? '',
    placeHolder: options.placeHolder,
    password: options.password ?? false,
    ignoreFocusOut: true,
    validateInput: options.validate,
  });
}

export function required(label: string): (value: string) => string | undefined {
  return (value: string) => (value.trim() ? undefined : `${label} is required`);
}

export async function inputPort(
  title: string,
  prompt: string,
  value: number,
): Promise<number | undefined> {
  const raw = await inputText({
    title,
    prompt,
    value: String(value),
    validate: (input) => {
      const parsed = Number(input);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        return 'Enter a port between 1 and 65535';
      }
      return undefined;
    },
  });
  if (raw === undefined) {
    return undefined;
  }
  return Number(raw);
}

export async function pickOne<T extends vscode.QuickPickItem>(
  items: T[],
  options: { title?: string; placeHolder?: string },
): Promise<T | undefined> {
  return vscode.window.showQuickPick(items, {
    title: options.title,
    placeHolder: options.placeHolder,
    ignoreFocusOut: true,
  });
}

export async function confirmModal(message: string, confirmLabel: string): Promise<boolean> {
  const answer = await vscode.window.showWarningMessage(message, { modal: true }, confirmLabel);
  return answer === confirmLabel;
}
