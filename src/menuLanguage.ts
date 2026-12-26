// Menu, button and command titles come from package.json, which VS Code translates to its own display language
// and which cannot be changed at run time. To follow `dotGitExplorer.language`, every command is declared twice:
// `<id>` with the title in VS Code's language and `<id>.otherLanguage` with the title in the other one
// (the two package.nls files hold each other's texts under those keys). A context key shows one set.
import * as vscode from 'vscode';
import type { Locale } from './git/i18n';

export const OTHER_LANGUAGE = '.otherLanguage';

/** Commands of the second set: each runs the command it stands for. */
export function registerOtherLanguageCommands(extension: vscode.Extension<unknown>): vscode.Disposable[] {
  const commands = extension.packageJSON.contributes.commands as { command: string }[];
  return commands.filter(({ command }) => command.endsWith(OTHER_LANGUAGE)).map(({ command }) =>
    vscode.commands.registerCommand(command, (...args: unknown[]) =>
      vscode.commands.executeCommand(command.slice(0, -OTHER_LANGUAGE.length), ...args)));
}

/** Show the menus in the language of the views. */
export function applyMenuLanguage(extension: vscode.Extension<unknown>, locale: Locale): void {
  // The titles VS Code has filled in tell the language it uses for them (it has no Japanese without the language pack).
  const commands = extension.packageJSON.contributes.commands as { command: string; title: string }[];
  const title = commands.find(({ command }) => command === 'dotGitExplorer.compareWithSnapshot')?.title ?? '';
  const menus: Locale = /[\u3040-\u30ff]/.test(title) ? 'ja' : 'en';
  void vscode.commands.executeCommand('setContext', 'dotGitExplorer.otherLanguage', menus !== locale);
}
