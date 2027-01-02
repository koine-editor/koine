import type { EditorState } from "@codemirror/state";
import type { LogEntry } from "../analysis";
import type { OutlineRule } from "../analysis";
import type { LocaleSetting } from "../i18n";
import type { PluginSyntax } from "../syntax";

export interface PreviewOutput {
  kind: string;
  path: string;
}

export interface BuildResult {
  ok: boolean;
  code: number;
  log: string;
  artifact: string | null;
  artifact_path?: string | null;
  diagnostics?: LogEntry[];
  cancelled?: boolean;
  timed_out?: boolean;
  watching?: boolean;
  previews?: PreviewOutput[];
}
export interface WatchStateEvent {
  running: boolean;
  path: string;
  code: number | null;
  cancelled: boolean;
  error: string | null;
}
export interface SynctexPoint {
  page: number;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
}
export interface SynctexLocation {
  file: string;
  line: number;
  column: number | null;
}
export interface CompletionItem {
  label: string;
  insert: string | null;
  detail: string | null;
}
export interface AppUpdateStatus {
  currentVersion: string;
  latestVersion: string;
  packageKind: string;
  available: boolean;
  canInstall: boolean;
  installBlocker: string | null;
  releaseUrl: string;
  notes: string;
  assetName: string | null;
  installCommand: string;
}
export interface AppUpdateInstallResult {
  message: string;
  restartRequired: boolean;
}
export interface AppUpdateProgress {
  phase: string;
  downloaded: number;
  total: number | null;
}
export interface DocTab {
  path: string;
  state: EditorState;
  dirty: boolean;
  externalChanged: boolean;
}
export interface BuildLineEvent {
  stream: string;
  line: string;
}
export type Tab = "files" | "outline" | "symbols" | "stats";
export interface PluginHooks {
  build: boolean;
  format: boolean;
  symbols: boolean;
  insert: boolean;
}
export interface SymbolItem {
  id: string;
  label: string;
  insert: string;
  hint: string | null;
  template: boolean;
}
export interface SymbolGroup {
  id: string;
  label: string;
  items: SymbolItem[];
}
export interface SymbolMenu {
  groups: SymbolGroup[];
}
export interface InsertPicker {
  kind: string;
  minRows: number;
  maxRows: number;
  minCols: number;
  maxCols: number;
}
export interface InsertItem {
  id: string;
  label: string;
  hint: string | null;
  glyph: string | null;
  picker: InsertPicker | null;
}
export interface InsertGroup {
  label: string;
  items: InsertItem[];
}
export interface InsertMenu {
  groups: InsertGroup[];
}
export interface PluginSettingCondition {
  key: string;
  equals: string | number | boolean;
}
export interface PluginSetting {
  key: string;
  kind: "text" | "number" | "range" | "toggle" | "select" | "directory" | "file";
  group: string;
  disabledWhen: PluginSettingCondition[];
  accept: string[];
  optionLabels: string[];
  label: string;
  help: string;
  placeholder: string | null;
  secret: boolean;
  multiline: boolean;
  options: string[];
  min: number | null;
  max: number | null;
  step: number | null;
  unit: string;
  default: string | number | boolean | null;
  value: string | number | boolean;
}
export interface RelatedRule {
  pattern: string;
  target_group?: number;
  prefix_group?: number | null;
  extension?: string | null;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  api: string;
  description: string;
  authors: string[];
  license: string;
  source: "user" | "dev";
  removable: boolean;
  enabled: boolean;
  loaded: boolean;
  loadError: string | null;
  signature: "verified" | "unknown" | "unsigned";
  keyId: string | null;
  trusted: boolean;
  apiSupported: boolean;
  hostApi: string;
  extensions: string[];
  syntax: PluginSyntax;
  capabilities: string[];
  hooks: PluginHooks;
  outline: OutlineRule[];
  related: RelatedRule[];
  settings: PluginSetting[];
  completion: CompletionItem[];
  icon: string | null;
  updateManifest: string | null;
}
export interface TrustedKeyInfo {
  keyId: string;
  name: string;
  publicKey: string;
  addedAt: string;
}
export interface UpdateInfo {
  id: string;
  name: string;
  currentVersion: string;
  version: string;
  notes: string;
  sha256: string;
  url: string;
  file: string;
  size: number | null;
  api: string | null;
}

export interface CatalogTool {
  id: string;
  label: string;
  commands: string[];
  description: unknown;
  guides: unknown;
}

export interface CatalogPlugin {
  id: string;
  name: string;
  version: string;
  api: string | null;
  description: unknown;
  extensions: string[];
  icon: string | null;
  tools: CatalogTool[];
  docs: string | null;
  url: string;
  sha256: string;
  file: string;
  size: number | null;
  keyId: string | null;
}

export interface ToolProbe {
  command: string;
  found: boolean;
  version: string;
}

export interface ExportReport {
  signature: "kept" | "dropped" | "none";
  path: string;
}
export type PluginUpdateState =
  | { status: "checking" | "updating" }
  | { status: "none" }
  | { status: "error"; error: string }
  | { status: "available"; info: UpdateInfo };
export type ThemeSetting = "system" | "light" | "dark";
export interface DocThemeColors {
  background: string;
  foreground: string;
  gutter: string;
  activeLine: string;
  selection: string;
  comment: string;
  keyword: string;
  string: string;
  number: string;
  function: string;
  attr: string;
  tag: string;
}
export interface DocumentThemeCustom {
  fontFamily: string;
  light: DocThemeColors;
  dark: DocThemeColors;
}
export interface PluginBuildSettings {
  autoBuildOnSave: boolean;
  buildTimeout: number;
  autoShowLog: AutoShowLog;
}
export type PluginBuildOverrides = Partial<PluginBuildSettings>;
export type StartupAction = "none" | "last";
export type AutoShowLog = "always" | "problems" | "never";
export type PdfBg = "theme" | "dark" | "black" | "light" | "white";
export interface Settings {
  theme: ThemeSetting;
  locale: LocaleSetting;
  startup: StartupAction;
  uiFontFamily: string;
  fontFamily: string;
  fontSize: number;
  uiFontSize: number;
  cursorWidth: number;
  lineHeight: number;
  accent: string;
  uiStyle: string;
  documentTheme: string;
  documentThemeCustom: DocumentThemeCustom;
  lineWrap: boolean;
  showLineNumbers: boolean;
  highlightCurrentLine: boolean;
  tabSize: number;
  pdfZoom: number;
  pdfBackground: PdfBg;
  textZoom: number;
  textBackground: PdfBg;
  htmlZoom: number;
  htmlBackground: PdfBg;
  autoShowLog: AutoShowLog;
  autoBuildOnSave: boolean;
  buildTimeout: number;
  pluginBuild: Record<string, PluginBuildOverrides>;
  updateChannel: "stable" | "unstable";
  downloadRules: string;
  sidebarWidth: number;
  splitRatio: number;
  buildPanelHeight: number;
  pluginPanelWidth: number;
  pluginPanelVisible: boolean;
  pluginPanelActive: string;
  selectableUiText: boolean;
}
export interface PluginPanelInfo {
  pluginId: string;
  pluginName: string;
  panelId: string;
  title: string;
  icon: string | null;
}

export interface UiThemeInfo {
  id: string;
  name: string;
}
export interface FormatSpec {
  before?: string;
  after?: string;
  line_prefix?: string;
}
export type SeverityKind = "error" | "warning" | "badbox" | "info";
