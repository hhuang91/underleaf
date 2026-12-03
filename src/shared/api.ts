import type {
  AppInfo,
  AppSettings,
  AssistantCheck,
  Compiler,
  CompileResult,
  DeepPartial,
  DetectedServer,
  FileNode,
  HistoryList,
  ImportFilesResult,
  ImportResult,
  InlineRequest,
  InlineResult,
  PdfRect,
  ProjectIndex,
  ProjectState,
  ProjectSummary,
  ProofreadRequest,
  ProofreadResult,
  ReadFileResult,
  RestoreResult,
  SourceLocation,
  TerminalInfo,
  TexStatus,
  UpdateStatus,
  VersionChange,
  VersionFile,
  VersionInfo,
  VersionRef,
  WriteFileResult,
  WordCount
} from './types'

export type ImportMode = 'ask' | 'keep-both' | 'replace'
export type ProjectTemplate = 'blank' | 'example'

export interface ProjectChangedEvent {
  id: string
  /** Project-relative paths that changed on disk. */
  paths: string[]
}

export interface CompileProgressEvent {
  id: string
  line: string
  /** A status notice from the app itself; stays visible until the compile ends. */
  sticky: boolean
}

/** A version was added to the project's history. */
export interface HistoryChangedEvent {
  id: string
}

export interface TerminalDataEvent {
  id: string
  data: string
}

export interface TerminalExitEvent {
  id: string
  exitCode: number
}

/** The answer so far of a proofreading request. */
export interface AssistantProgressEvent {
  id: string
  text: string
  /** The model is still in its reasoning phase. */
  thinking: boolean
}

// The PDF can be shown in a window of its own. The main window keeps the
// project; the PDF window shows what the main window tells it, and asks the
// main window to do what would change anything. The main process passes their
// messages on (see src/main/pdfWindow.ts).

/** What the PDF window shows. The main window sends the parts that change. */
export interface PdfWindowState {
  projectId: string | null
  /** The project's name, for the window title. */
  name: string
  /**
   * The PDF as the main window has it, read once its compile finished. (The
   * file itself is rewritten while the next compile runs.)
   */
  pdf: { version: number; data: Uint8Array } | null
  pane: 'pdf' | 'logs'
  compiling: boolean
  progress: string
  progressNote: string
  loading: boolean
  rootDoc: string | null
  result: CompileResult | null
}

/** Main window -> PDF window. */
export type ToPdfWindow =
  | { type: 'state'; patch: Partial<PdfWindowState> }
  /** A place in the PDF to show; none means that nothing matched. */
  | { type: 'highlight'; rects: PdfRect[] }

/** PDF window -> main window. */
export type FromPdfWindow =
  /** The window has loaded and needs the whole state. */
  | { type: 'ready' }
  | { type: 'compile'; fromScratch: boolean }
  | { type: 'stop' }
  | { type: 'pane'; pane: 'pdf' | 'logs' }
  /** Open a file in the editor, at a line if there is one. */
  | { type: 'jump'; file: string; line: number | null; column: number | null }
  | { type: 'clearCache' }
  | { type: 'trustRc' }
  /** Show where the editor's cursor is in the PDF. */
  | { type: 'syncToPdf' }

/** What the main window hears from the PDF window, and from the main process that it closed. */
export type PdfWindowEvent = FromPdfWindow | { type: 'closed' }

/** The API exposed to the renderer as `window.api`. */
export interface UnderleafApi {
  app: {
    info(): Promise<AppInfo>
    getSettings(): Promise<AppSettings>
    updateSettings(patch: DeepPartial<AppSettings>): Promise<AppSettings>
    chooseDirectory(title: string): Promise<string | null>
    openExternal(url: string): Promise<void>
    showItemInFolder(path: string): Promise<void>
    texStatus(refresh: boolean): Promise<TexStatus>
    /** Absolute path of a file dropped onto the window. */
    pathForFile(file: File): string
    /** Another window (the PDF window, say) changed the settings. */
    onSettingsChanged(cb: (settings: AppSettings) => void): () => void
    onMenuCommand(cb: (command: string) => void): () => void
    /**
     * Registers the handler that saves pending edits before the window closes.
     * The window waits for the returned promise (with a timeout). Resolving
     * with false means that something could not be saved; the user is then
     * asked before the window closes.
     */
    onFlushRequest(cb: () => Promise<boolean>): () => void
  }
  projects: {
    list(): Promise<ProjectSummary[]>
    create(name: string, template: ProjectTemplate): Promise<ProjectSummary>
    pickZip(): Promise<string | null>
    importZip(zipPath: string, mode: ImportMode): Promise<ImportResult>
    addFolder(): Promise<ProjectSummary | null>
    /** Shows a save dialog; resolves with the saved path or null when cancelled. */
    exportZip(id: string): Promise<string | null>
    rename(id: string, name: string): Promise<ProjectSummary>
    copy(id: string, name: string): Promise<ProjectSummary>
    remove(id: string): Promise<void>
    reveal(id: string): Promise<void>
    open(id: string): Promise<ProjectState>
    close(id: string): Promise<void>
    setCompiler(id: string, compiler: Compiler): Promise<void>
    /** Pass null to go back to auto-detection. Resolves with the effective main document. */
    setRootDoc(id: string, path: string | null): Promise<string | null>
    /** Allows the project's latexmkrc, as it is now, to be used when compiling. */
    trustRc(id: string): Promise<void>
    index(id: string): Promise<ProjectIndex>
    wordCount(id: string): Promise<WordCount>
    onChanged(cb: (event: ProjectChangedEvent) => void): () => void
  }
  files: {
    tree(id: string): Promise<FileNode[]>
    read(id: string, path: string): Promise<ReadFileResult>
    readBinary(id: string, path: string): Promise<Uint8Array>
    /**
     * Writes a text file. `base` is the fingerprint (`hash` from `read`, or
     * from the last write) of the file that the content was made from: when
     * another program has changed the file since, nothing is written and the
     * result says so. `replace` writes regardless, after keeping what is on
     * disk as a version.
     */
    write(
      id: string,
      path: string,
      content: string,
      eol: '\n' | '\r\n',
      base: string | null,
      replace: boolean
    ): Promise<WriteFileResult>
    createFile(id: string, path: string, content: string): Promise<void>
    createFolder(id: string, path: string): Promise<void>
    rename(id: string, path: string, newName: string): Promise<string>
    move(id: string, path: string, destFolder: string): Promise<string>
    /**
     * Moves the entry to the system trash. Resolves with false, having deleted
     * nothing, when there is no trash for its location; call again with
     * `permanently` once the user has agreed to delete it for good.
     */
    remove(id: string, path: string, permanently: boolean): Promise<boolean>
    pickAndImport(id: string, destFolder: string): Promise<ImportFilesResult | null>
    /**
     * Copies files into the project. Only paths that the user handed over are
     * accepted: ones picked in a dialog, or dropped on the window and resolved
     * with `app.pathForFile`.
     */
    importPaths(
      id: string,
      destFolder: string,
      absPaths: string[],
      overwrite: boolean
    ): Promise<ImportFilesResult>
    reveal(id: string, path: string): Promise<void>
  }
  compile: {
    run(id: string, fromScratch: boolean): Promise<CompileResult>
    stop(id: string): Promise<void>
    clearCache(id: string): Promise<void>
    /** The latest PDF, with the same version number that compile results carry. */
    readPdf(id: string): Promise<{ data: Uint8Array; version: number } | null>
    savePdf(id: string): Promise<string | null>
    openBuildFolder(id: string): Promise<void>
    syncToPdf(id: string, file: string, line: number, column: number): Promise<PdfRect[]>
    syncToSource(id: string, page: number, x: number, y: number): Promise<SourceLocation | null>
    onProgress(cb: (event: CompileProgressEvent) => void): () => void
  }
  history: {
    /** The project's versions, newest first, at most `limit` of them. */
    list(id: string, limit: number): Promise<HistoryList>
    /** Saves the project as it is on disk under a name. */
    save(id: string, label: string): Promise<VersionInfo>
    /** The files that differ between two states; `from` null stands for an empty project. */
    changes(id: string, from: VersionRef | null, to: VersionRef): Promise<VersionChange[]>
    /** One file in both states. */
    file(id: string, from: VersionRef | null, to: VersionRef, path: string): Promise<VersionFile>
    /**
     * Puts one file, or with `path` null the whole project, back the way it was
     * in a version. The state it replaces is saved as a version first. Resolves
     * with the files that were left as they are, and why.
     */
    restore(id: string, version: string, path: string | null): Promise<RestoreResult>
    onChanged(cb: (event: HistoryChangedEvent) => void): () => void
  }
  /** The writing assistant (see src/main/assistant.ts). */
  assistant: {
    /** The text models of the configured server. */
    models(): Promise<string[]>
    /** Model servers that answer on this computer. */
    detect(): Promise<DetectedServer[]>
    /** Tries the configured server and model. */
    check(): Promise<AssistantCheck>
    /** Resolves with null when the request was replaced by a newer one or cancelled. */
    complete(request: InlineRequest): Promise<InlineResult | null>
    /** Resolves with null when the request was cancelled. Progress arrives through `onProgress`. */
    proofread(request: ProofreadRequest): Promise<ProofreadResult | null>
    cancel(id: string): Promise<void>
    /**
     * Stores an API key for the server that the settings name now (it is sent
     * to no other); an empty key removes the stored one.
     */
    setKey(key: string): Promise<void>
    /** Whether a key is stored, and for which server (scheme, host and port). */
    keyStatus(): Promise<{ origin: string | null; forThisServer: boolean }>
    onProgress(cb: (event: AssistantProgressEvent) => void): () => void
  }
  /** The PDF in a window of its own. */
  pdfWindow: {
    /** Opens the PDF window, or brings it to the front. */
    open(): Promise<void>
    close(): Promise<void>
    /**
     * Sends a message to the other window. Only the kinds meant for the other
     * window arrive there (see ToPdfWindow and FromPdfWindow).
     */
    post(message: ToPdfWindow | FromPdfWindow): void
    onMessage(cb: (message: ToPdfWindow | PdfWindowEvent) => void): () => void
  }
  /** Terminals in the panel under the editor (see src/main/terminals.ts). */
  terminals: {
    /** Starts a shell in the project's folder. */
    create(projectId: string, cols: number, rows: number): Promise<TerminalInfo>
    resize(id: string, cols: number, rows: number): Promise<void>
    kill(id: string): Promise<void>
    /** Keys typed (or text pasted) into it. */
    write(id: string, data: string): void
    /** This much of its output has been shown (the shell waits when the window falls behind). */
    shown(id: string, chars: number): void
    onData(cb: (event: TerminalDataEvent) => void): () => void
    onExit(cb: (event: TerminalExitEvent) => void): () => void
  }
  /** Updates, only when the user asks for them (see src/main/updates.ts). */
  updates: {
    status(): Promise<UpdateStatus>
    /** Asks GitHub for the latest release. Resolves with the outcome. */
    check(): Promise<UpdateStatus>
    /**
     * Starts downloading the version that the last check found, where the app
     * installs updates itself. Progress arrives through `onStatus`.
     */
    download(): Promise<void>
    cancel(): Promise<void>
    /**
     * Quits the app the usual way (saving everything); once it has quit, the
     * downloaded version is installed and started.
     */
    install(): Promise<void>
    onStatus(cb: (status: UpdateStatus) => void): () => void
  }
}
