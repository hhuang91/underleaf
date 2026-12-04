// Types shared between the main process, the preload bridge and the renderer.

export type Compiler = 'pdflatex' | 'latex' | 'xelatex' | 'lualatex'

export const COMPILERS: ReadonlyArray<{ id: Compiler; label: string }> = [
  { id: 'pdflatex', label: 'pdfLaTeX' },
  { id: 'latex', label: 'LaTeX' },
  { id: 'xelatex', label: 'XeLaTeX' },
  { id: 'lualatex', label: 'LuaLaTeX' }
]

export function compilerLabel(c: Compiler): string {
  return COMPILERS.find((x) => x.id === c)?.label ?? c
}

/** Where the TeX engine comes from. */
export type EngineBackend = 'auto' | 'system' | 'tectonic'

export type OverallTheme = 'default' | 'light'
export type Keybindings = 'default' | 'vim' | 'emacs'
export type LayoutView = 'split' | 'editor' | 'pdf'
export type LineHeight = 'compact' | 'normal' | 'wide'
export type EditorFontFamily = 'monaco' | 'lucida'

export interface EditorSettings {
  fontSize: number
  fontFamily: EditorFontFamily
  lineHeight: LineHeight
  theme: string
  keybindings: Keybindings
  autoComplete: boolean
  autoCloseBrackets: boolean
  codeCheck: boolean
  spellCheck: boolean
}

export interface LayoutSettings {
  view: LayoutView
  fileTreeWidth: number
  /** Fraction (0..1) of the editor+PDF area given to the editor in split view. */
  editorRatio: number
  outlineOpen: boolean
  /** Height in pixels of the terminal panel under the editor. */
  terminalHeight: number
}

export interface WindowBounds {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

export interface HistorySettings {
  /** Save versions of the open project automatically. */
  auto: boolean
  /** An automatic version is saved after this many edits. */
  editsPerVersion: number
  /**
   * What counts as one edit: any amount of changes, followed by this many
   * seconds without one.
   */
  editPauseSeconds: number
}

/** When the writing assistant suggests how the text goes on. */
export type InlineSuggestions = 'auto' | 'manual' | 'off'

export interface AssistantSettings {
  /**
   * Talk to the model server at all. Off until the user turns it on: nothing
   * of a project is sent anywhere before that.
   */
  enabled: boolean
  /** Address of an OpenAI-compatible API, such as http://localhost:11434/v1. */
  url: string
  /** The model, by the name the server gives it. */
  model: string
  /** 'auto': after a pause in typing; 'manual': only when asked for; 'off': never. */
  inline: InlineSuggestions
}

export interface AppSettings {
  /** Folder that holds one sub-folder per project. */
  libraryPath: string
  /** Folders outside the library that were added with "Open existing folder". */
  externalProjects: string[]
  engineBackend: EngineBackend
  /** Optional override: folder that contains pdflatex/latexmk. Empty = auto-detect. */
  texBinPath: string
  autoCompile: boolean
  stopOnFirstError: boolean
  overallTheme: OverallTheme
  editor: EditorSettings
  layout: LayoutSettings
  history: HistorySettings
  assistant: AssistantSettings
  /** 'page-width', 'page-height' or a numeric scale such as '1.25'. */
  pdfZoom: string
  /** Project folder -> file that was open last time. */
  lastOpenFile: Record<string, string>
  /**
   * Project folder -> fingerprint of the latexmkrc the user allowed for it.
   * Kept here, not in the project, so that an archive or a repository cannot
   * bring its own permission along.
   */
  trustedRc: Record<string, string>
  windowBounds: WindowBounds | null
  /** Where the PDF window was last ("PDF in separate window"). */
  pdfWindowBounds: WindowBounds | null
}

// -------------------------------------------------------------- terminals

/** A terminal in the panel under the editor. */
export interface TerminalInfo {
  id: string
  /** The shell, as its tab is named ("PowerShell", "zsh"). */
  name: string
}

// ---------------------------------------------------------------- updates

/**
 * How a new version gets onto this computer: 'install' when the app installs
 * it itself (the Windows app that the installer installed); otherwise the
 * user downloads it: a disk image ('mac'), the portable Windows app
 * ('portable'), or whatever this build came from ('manual').
 */
export type UpdateMode = 'install' | 'mac' | 'portable' | 'manual'

/** Where "Check for Updates" stands. */
export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  /** No newer version; `version` is the latest one there is. */
  | { state: 'latest'; version: string }
  /** `page` is the release's page, with its notes and files. */
  | { state: 'available'; version: string; mode: UpdateMode; page: string }
  | { state: 'downloading'; version: string; percent: number }
  /** Downloaded: installed when the app restarts for it, or the next time it quits. */
  | { state: 'ready'; version: string }
  /** `page`: where to get the new version by hand. */
  | { state: 'error'; during: 'check' | 'download' | 'install'; message: string; page: string }

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends ReadonlyArray<unknown>
    ? T[K]
    : T[K] extends Record<string, unknown> | object
      ? DeepPartial<T[K]>
      : T[K]
}

// ---------------------------------------------------------------- projects

export interface ProjectSummary {
  /** Opaque identifier (derived from the folder path). */
  id: string
  name: string
  /** Absolute folder path. */
  path: string
  /** 'library' = lives in the library folder, 'external' = linked folder elsewhere. */
  location: 'library' | 'external'
  modifiedAt: number
}

export interface FileNode {
  name: string
  /** POSIX-style path relative to the project root. */
  path: string
  type: 'file' | 'folder'
  children?: FileNode[]
}

export interface ProjectState {
  summary: ProjectSummary
  tree: FileNode[]
  /** The main document that is compiled (explicit setting or auto-detected). */
  rootDoc: string | null
  /** True when the main document was chosen by the user rather than detected. */
  rootDocExplicit: boolean
  compiler: Compiler
  lastOpenFile: string | null
}

export type ReadFileResult =
  | {
      kind: 'text'
      content: string
      eol: '\n' | '\r\n'
      mtimeMs: number
      size: number
      /** The file was not valid UTF-8 and was decoded as Latin-1. */
      transcoded: boolean
      /** Fingerprint (SHA-256) of the bytes on disk, for `files.write`. */
      hash: string
    }
  | {
      kind: 'image' | 'pdf' | 'binary'
      size: number
      mtimeMs: number
      reason?: 'too-large'
    }

/** What `files.write` did. */
export interface WriteFileResult {
  /**
   * The file had changed on disk since the version the edit started from
   * (another program wrote it): nothing was written. `hash` is then what is
   * on disk now.
   */
  conflict: boolean
  /** Fingerprint of what is on disk now. */
  hash: string
  /**
   * With `replace`: a version in History holds the file as it was before it
   * was replaced. False when none could (see HistoryManager.keepBeforeOverwrite).
   */
  kept?: boolean
}

export type ImportResult =
  | { status: 'imported'; project: ProjectSummary; replaced: boolean }
  | { status: 'conflict'; zipPath: string; proposedName: string; existing: ProjectSummary }

export interface ImportFilesResult {
  imported: string[]
  /** Relative paths that already exist; nothing was copied when this is non-empty. */
  conflicts: string[]
  /** The absolute source paths, so the caller can retry with overwrite enabled. */
  sources: string[]
}

export interface BibEntryInfo {
  key: string
  type: string
  title?: string
  author?: string
  year?: string
  file: string
}

/** Project-wide symbols used for autocompletion. */
export interface ProjectIndex {
  labels: Array<{ name: string; file: string }>
  bibEntries: BibEntryInfo[]
  commands: string[]
  environments: string[]
}

export interface WordCount {
  words: number
  headers: number
  mathInline: number
  mathDisplay: number
  files: number
}

// ----------------------------------------------------------------- history

/** A saved state of the whole project (a git commit). */
export interface VersionInfo {
  /** The commit id. */
  id: string
  /** 'named' was saved by the user under a name, 'auto' by the app. */
  kind: 'named' | 'auto'
  /** The name the user gave it, or why it was saved automatically. */
  label: string
  /** Milliseconds since the epoch. */
  time: number
  author: string
  /**
   * A commit on the repository's own branch, as opposed to one that Underleaf
   * keeps on the side (see src/main/history.ts).
   */
  onBranch: boolean
}

export interface HistoryList {
  /**
   * 'own': a repository Underleaf created for the project; saving a version
   * by name commits to its branch. 'yours': a repository that was already
   * there; Underleaf keeps its versions beside your branches and never commits
   * to them. 'none': nothing has been saved yet. 'unsupported': the folder's
   * version control is of a kind Underleaf does not work with.
   */
  repository: 'own' | 'yours' | 'none' | 'unsupported'
  /** Why, when the repository is unsupported. */
  reason?: string
  /** Newest first. */
  versions: VersionInfo[]
  /** There are older versions than the ones listed. */
  more: boolean
}

export interface VersionChange {
  /** POSIX-style path relative to the project root. */
  path: string
  status: 'added' | 'modified' | 'deleted'
}

/** One file in two states, for showing what changed. Null: no such file in that state. */
export type VersionFile =
  | { kind: 'text'; before: string | null; after: string | null }
  | { kind: 'image'; mime: string; before: Uint8Array | null; after: Uint8Array | null }
  | { kind: 'binary'; before: number | null; after: number | null }

/** A version id, or the files as they are in the project folder right now. */
export type VersionRef = string | 'current'

/** What a restore left undone. Empty lists: everything is as it was in the version. */
export interface RestoreResult {
  /**
   * Files that were left as they are on purpose: 'unversioned' is a file in
   * the folder that Underleaf keeps no versions of (git ignores it, it is too
   * large, or it is in a folder that is a repository of its own), so replacing
   * it could not be undone; 'lfs' is a file that the version only has a Git
   * LFS pointer for; 'link' is a symbolic link, now or in the version; 'name'
   * cannot exist on this system.
   */
  left: Array<{ path: string; reason: 'unversioned' | 'lfs' | 'link' | 'name' }>
  /** Files that could not be written or removed (read-only, in use, ...). */
  failed: Array<{ path: string; message: string }>
}

// --------------------------------------------------------------- assistant

/** A model server that answered on this computer. */
export interface DetectedServer {
  /** The program that usually listens there, such as "Ollama". */
  name: string
  /** The address to use, such as http://127.0.0.1:11434/v1. */
  url: string
  /** The models it offers (text models only). */
  models: string[]
}

/** The outcome of trying the configured server and model. */
export interface AssistantCheck {
  models: string[]
  model: string
  /** How long the model took for a one-word answer. */
  ms: number
}

/** Asks for the words that continue the text at the cursor. */
export interface InlineRequest {
  /** Chosen by the renderer; a newer request makes an older one pointless. */
  id: string
  /** The file, relative to the project (it tells the model what kind of text this is). */
  path: string
  /** The text just before the cursor (an excerpt). */
  before: string
  /** The text just after it (an excerpt). */
  after: string
  /** 'auto' requests are only served while suggestions after a pause are on. */
  trigger: 'auto' | 'manual'
}

export interface InlineResult {
  /** What to insert at the cursor; empty when the model had nothing to offer. */
  text: string
  /** A reasoning model spent its whole answer on thinking. */
  thinking?: boolean
}

export interface ProofreadRequest {
  id: string
  path: string
  /** The passage to correct. */
  text: string
}

/** At most this much is proofread in one go: more would not fit what small models can take in. */
export const MAX_PROOFREAD_CHARS = 6000

export interface ProofreadResult {
  /** The corrected passage. */
  text: string
  /** The answer stopped before its end (a limit of the server); its end is missing. */
  truncated: boolean
  /** A reasoning model spent its whole answer on thinking. */
  thinking?: boolean
}

// ----------------------------------------------------------------- compile

export type LogLevel = 'error' | 'warning' | 'typesetting' | 'info'

export interface LogEntry {
  level: LogLevel
  message: string
  /** Extra context taken from the log. */
  content?: string
  /** Advice from the app on what to do about it, in plain language. */
  hint?: string
  /** Project-relative path when the file belongs to the project. */
  file?: string
  line?: number
  source: 'latex' | 'bibtex' | 'engine'
}

export type CompileStatus =
  | 'success' // PDF produced, no errors
  | 'failure' // LaTeX errors (a PDF may still have been produced)
  | 'stopped'
  | 'timedout'
  | 'no-engine'
  | 'error' // unexpected internal problem

export interface EngineInfo {
  backend: 'system' | 'tectonic'
  /** Human readable, e.g. "pdfLaTeX via latexmk (TeX Live)". */
  label: string
}

export interface CompileResult {
  status: CompileStatus
  /** A PDF from this (or an earlier, still valid) run is available. */
  hasPdf: boolean
  /** Changes whenever a new PDF was written. */
  pdfVersion: number
  entries: LogEntry[]
  rawLog: string
  engine: EngineInfo | null
  durationMs: number
  rootDoc: string | null
  counts: { errors: number; warnings: number; typesetting: number }
  /**
   * The project has a latexmkrc that was left out of this compile because the
   * user has not allowed it yet. (Such a file can run commands.)
   */
  rcIgnored?: boolean
}

export interface TexStatus {
  system: {
    found: boolean
    binDir?: string
    distribution?: string
    hasLatexmk: boolean
    engines: Compiler[]
  }
  tectonic: {
    found: boolean
    path?: string
  }
}

/** Rectangle on a PDF page in PDF points, measured from the top-left corner. */
export interface PdfRect {
  page: number
  x: number
  y: number
  width: number
  height: number
}

export interface SourceLocation {
  file: string
  line: number
  column: number
}

export interface AppInfo {
  version: string
  platform: 'win32' | 'darwin' | 'linux'
  isPackaged: boolean
  /**
   * Set in the build for Macs that cannot run macOS 13: it uses an older
   * Electron (the last one for macOS 12), which gets no security fixes after
   * January 2027. `newerMac`: this Mac could run the regular build. Null in
   * the regular builds.
   */
  macos12Build: { electron: string; newerMac: boolean } | null
}
