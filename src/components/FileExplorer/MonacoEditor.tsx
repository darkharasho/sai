import { useEffect, useRef, useState, useCallback } from 'react';
import * as monaco from 'monaco-editor';
import { getActiveHighlightTheme, buildMonacoThemeData } from '../../themes';
import { registerMonacoEditor, unregisterMonacoEditor } from '../../utils/monacoEditorRegistry';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { SharedStyle } from '../SharedStyle';

// Monaco environment setup for workers
self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case 'json':
        return new jsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new cssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new htmlWorker();
      case 'typescript':
      case 'javascript':
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

// Register SAI dark theme — colors kept in sync with --surface-* CSS vars
monaco.editor.defineTheme('sai-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0f1318',
    'editor.foreground': '#bec6d0',
    'editorLineNumber.foreground': '#5a6a7a',
    'editorLineNumber.activeForeground': '#a0acbb',
    'editor.selectionBackground': '#252d3a',
    'editor.lineHighlightBackground': '#161b22',
    'editorWidget.background': '#090c0e',
    'editorWidget.border': '#1e2228',
    'input.background': '#161b22',
    'input.border': '#1e2228',
    'dropdown.background': '#1d2430',
    'list.hoverBackground': '#252d3a',
    'minimap.background': '#090c0e',
    'scrollbar.shadow': '#00000000',
    'editorOverviewRuler.border': '#00000000',
  },
});

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.json': 'json', '.jsonc': 'json', '.json5': 'json',
  '.html': 'html', '.htm': 'html', '.xhtml': 'html',
  '.css': 'css', '.scss': 'scss', '.sass': 'scss', '.less': 'less',
  '.md': 'markdown', '.markdown': 'markdown', '.mdx': 'mdx',
  '.py': 'python', '.pyi': 'python', '.pyw': 'python',
  '.rs': 'rust', '.go': 'go',
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.scala': 'scala', '.sc': 'scala',
  '.rb': 'ruby', '.rake': 'ruby', '.gemspec': 'ruby',
  '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
  '.cs': 'csharp', '.csx': 'csharp',
  '.fs': 'fsharp', '.fsi': 'fsharp', '.fsx': 'fsharp',
  '.vb': 'vb',
  '.swift': 'swift', '.m': 'objective-c', '.mm': 'objective-c',
  '.dart': 'dart', '.lua': 'lua', '.r': 'r',
  '.pl': 'perl', '.pm': 'perl',
  '.php': 'php', '.phtml': 'php',
  '.clj': 'clojure', '.cljs': 'clojure', '.cljc': 'clojure', '.edn': 'clojure',
  '.ex': 'elixir', '.exs': 'elixir',
  '.jl': 'julia', '.pas': 'pascal', '.pp': 'pascal',
  '.tcl': 'tcl', '.coffee': 'coffeescript',
  '.sol': 'solidity', '.sv': 'systemverilog', '.svh': 'systemverilog',
  '.wgsl': 'wgsl', '.proto': 'protobuf',
  '.tf': 'hcl', '.tfvars': 'hcl', '.hcl': 'hcl',
  '.bicep': 'bicep', '.abap': 'abap', '.apex': 'apex',
  '.cls': 'apex', '.trigger': 'apex',
  '.azcli': 'azcli',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.toml': 'ini', '.ini': 'ini', '.cfg': 'ini', '.conf': 'ini', '.properties': 'ini',
  '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell', '.ksh': 'shell',
  '.ps1': 'powershell', '.psm1': 'powershell', '.psd1': 'powershell',
  '.bat': 'bat', '.cmd': 'bat',
  '.xml': 'xml', '.xsd': 'xml', '.xsl': 'xml', '.xslt': 'xml', '.svg': 'xml', '.plist': 'xml',
  '.sql': 'sql', '.mysql': 'mysql', '.pgsql': 'pgsql',
  '.vue': 'html', '.svelte': 'html', '.hbs': 'handlebars', '.handlebars': 'handlebars',
  '.pug': 'pug', '.jade': 'pug', '.twig': 'twig', '.liquid': 'liquid',
  '.razor': 'razor', '.cshtml': 'razor',
  '.graphql': 'graphql', '.gql': 'graphql',
  '.rst': 'restructuredtext',
  '.scm': 'scheme', '.ss': 'scheme', '.rkt': 'scheme',
  '.st': 'st', '.q': 'qsharp', '.qs': 'qsharp',
  '.dockerfile': 'dockerfile',
  '.cypher': 'cypher', '.cyp': 'cypher',
  '.sparql': 'sparql', '.rq': 'sparql',
  '.redis': 'redis',
};

const FILENAME_TO_LANG: Record<string, string> = {
  'dockerfile': 'dockerfile',
  'containerfile': 'dockerfile',
  'makefile': 'shell',
  'gnumakefile': 'shell',
  'gemfile': 'ruby',
  'rakefile': 'ruby',
  'guardfile': 'ruby',
  'capfile': 'ruby',
  'podfile': 'ruby',
  'vagrantfile': 'ruby',
  '.gitignore': 'ini',
  '.gitattributes': 'ini',
  '.editorconfig': 'ini',
  '.npmrc': 'ini',
  '.env': 'shell',
};

export function detectLanguage(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const byName = FILENAME_TO_LANG[name];
  if (byName) return byName;
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'plaintext';
  const ext = name.slice(dot);
  return EXT_TO_LANG[ext] ?? 'plaintext';
}

interface MonacoEditorProps {
  filePath: string;
  content: string;
  fontSize?: number;
  minimap?: boolean;
  initialLine?: number;
  projectPath?: string;
  onSave: (filePath: string, content: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onContentChange?: (filePath: string, content: string) => void;
  onLineRevealed?: () => void;
  onTogglePreview?: () => void;
}

export default function MonacoEditor({ filePath, content, fontSize = 13, minimap = true, initialLine, projectPath, onSave, onDirtyChange, onContentChange, onLineRevealed, onTogglePreview }: MonacoEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const onContentChangeRef = useRef(onContentChange);
  const decorationsRef = useRef<string[]>([]);
  const headContentRef = useRef<string[] | null>(null);
  const decorationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True while we programmatically replace the model from an external `content` change,
  // so the change-listener doesn't mistake the reload for a user edit and mark it dirty.
  const applyingExternalRef = useRef(false);
  onContentChangeRef.current = onContentChange;
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [cursorPosition, setCursorPosition] = useState({ line: 1, column: 1 });
  const language = detectLanguage(filePath);

  const handleSave = useCallback(async () => {
    if (!editorRef.current) return;
    const currentContent = editorRef.current.getValue();
    try {
      await onSave(filePath, currentContent);
      setDirty(false);
      onDirtyChange?.(false);
      setSaveError(false);
      fetchHeadContent();
    } catch {
      setSaveError(true);
      setTimeout(() => setSaveError(false), 3000);
    }
  }, [filePath, onSave, onDirtyChange]);

  const computeAndApplyDecorations = useCallback(() => {
    if (!editorRef.current || !headContentRef.current) return;
    const headLines = headContentRef.current;
    const currentLines = editorRef.current.getValue().split('\n');
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];

    const addDeco = (startLine: number, endLine: number, cls: string, color: string, wholeLine = true) => {
      decorations.push({
        range: new monaco.Range(startLine, 1, endLine, 1),
        options: {
          ...(wholeLine ? { isWholeLine: true } : {}),
          linesDecorationsClassName: cls,
          minimap: { color, position: monaco.editor.MinimapPosition.Inline },
        },
      });
    };

    // Line similarity: ratio of common characters (0-1)
    const similarity = (a: string, b: string): number => {
      if (a === b) return 1;
      if (!a.length || !b.length) return 0;
      const short = a.length < b.length ? a : b;
      const long = a.length < b.length ? b : a;
      let matches = 0;
      const used = new Array(long.length).fill(false);
      for (let i = 0; i < short.length; i++) {
        for (let j = 0; j < long.length; j++) {
          if (!used[j] && short[i] === long[j]) { matches++; used[j] = true; break; }
        }
      }
      return matches / long.length;
    };

    // Classify lines within a hunk using similarity matching
    const classifyHunk = (oldStart: number, oldEnd: number, newStart: number, newEnd: number) => {
      const oldSlice = headLines.slice(oldStart, oldEnd);
      const newSlice = currentLines.slice(newStart, newEnd);
      if (oldSlice.length === 0 && newSlice.length > 0) {
        addDeco(newStart + 1, newEnd, 'git-gutter-added', '#2ea04370');
        return;
      }
      if (newSlice.length === 0 && oldSlice.length > 0) {
        const delLine = Math.min(currentLines.length, newStart + 1);
        addDeco(delLine, delLine, 'git-gutter-deleted', '#f8514970', false);
        return;
      }

      // Match each new line to the best old line by similarity
      const oldUsed = new Array(oldSlice.length).fill(false);
      const newType: ('added' | 'modified')[] = new Array(newSlice.length).fill('added');

      for (let n = 0; n < newSlice.length; n++) {
        let bestSim = 0.4; // minimum threshold to count as modified
        let bestO = -1;
        for (let o = 0; o < oldSlice.length; o++) {
          if (oldUsed[o]) continue;
          const sim = similarity(oldSlice[o].trim(), newSlice[n].trim());
          if (sim > bestSim) { bestSim = sim; bestO = o; }
        }
        if (bestO >= 0) {
          oldUsed[bestO] = true;
          newType[n] = 'modified';
        }
      }

      // Apply decorations, grouping consecutive same-type lines
      let i = 0;
      while (i < newSlice.length) {
        const type = newType[i];
        let j = i + 1;
        while (j < newSlice.length && newType[j] === type) j++;
        const cls = type === 'added' ? 'git-gutter-added' : 'git-gutter-modified';
        const color = type === 'added' ? '#2ea04370' : '#0078d470';
        addDeco(newStart + i + 1, newStart + j, cls, color);
        i = j;
      }

      // Unmatched old lines = deletions — show triangle after the last new line in hunk
      const unmatchedOld = oldUsed.filter(u => !u).length;
      if (unmatchedOld > 0) {
        const delLine = Math.min(currentLines.length, newEnd + 1);
        addDeco(delLine, delLine, 'git-gutter-deleted', '#f8514970', false);
      }
    };

    // Find matching (anchor) lines using greedy forward scan
    const oldLen = headLines.length;
    const newLen = currentLines.length;
    let oldIdx = 0;
    let newIdx = 0;

    while (oldIdx < oldLen || newIdx < newLen) {
      if (oldIdx < oldLen && newIdx < newLen && headLines[oldIdx] === currentLines[newIdx]) {
        oldIdx++;
        newIdx++;
      } else {
        // Find next resync point
        let bestOld = -1;
        let bestNew = -1;
        let bestCost = Infinity;
        const searchLimit = Math.min(50, Math.max(oldLen - oldIdx, newLen - newIdx) + 1);
        for (let skip = 0; skip < searchLimit; skip++) {
          if (newIdx + skip <= newLen && oldIdx < oldLen) {
            for (let j = 0; j <= skip && oldIdx + j <= oldLen; j++) {
              if (oldIdx + j < oldLen && newIdx + skip < newLen && headLines[oldIdx + j] === currentLines[newIdx + skip]) {
                if (j + skip < bestCost) { bestCost = j + skip; bestOld = oldIdx + j; bestNew = newIdx + skip; }
                break;
              }
            }
          }
          if (newIdx + skip < newLen && oldIdx < oldLen) {
            for (let j = skip + 1; j < searchLimit && oldIdx + j <= oldLen; j++) {
              if (oldIdx + j < oldLen && newIdx + skip < newLen && headLines[oldIdx + j] === currentLines[newIdx + skip]) {
                if (j + skip < bestCost) { bestCost = j + skip; bestOld = oldIdx + j; bestNew = newIdx + skip; }
                break;
              }
            }
          }
        }

        const endOld = bestCost === Infinity ? oldLen : bestOld;
        const endNew = bestCost === Infinity ? newLen : bestNew;

        classifyHunk(oldIdx, endOld, newIdx, endNew);

        oldIdx = endOld;
        newIdx = endNew;
        if (bestCost === Infinity) break;
      }
    }

    decorationsRef.current = editorRef.current.deltaDecorations(
      decorationsRef.current,
      decorations,
    );
  }, []);

  const scheduleDecorationUpdate = useCallback(() => {
    if (decorationTimerRef.current) clearTimeout(decorationTimerRef.current);
    decorationTimerRef.current = setTimeout(computeAndApplyDecorations, 150);
  }, [computeAndApplyDecorations]);

  const fetchHeadContent = useCallback(async () => {
    if (!projectPath) return;
    try {
      const relativePath = filePath.startsWith(projectPath)
        ? filePath.slice(projectPath.length).replace(/^\//, '')
        : filePath;
      const headText = await window.sai.gitShow(projectPath, relativePath, 'HEAD');
      headContentRef.current = headText.split('\n');
      computeAndApplyDecorations();
    } catch {
      headContentRef.current = null;
    }
  }, [projectPath, filePath, computeAndApplyDecorations]);

  // Create editor on mount
  useEffect(() => {
    if (!containerRef.current) return;

    const editor = monaco.editor.create(containerRef.current, {
      value: content,
      language,
      theme: 'sai-dark',
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
      fontSize,
      lineHeight: 20,
      minimap: { enabled: minimap },
      scrollBeyondLastLine: false,
      automaticLayout: true,
      fixedOverflowWidgets: true,
      padding: { top: 8 },
      renderLineHighlight: 'line',
      cursorBlinking: 'smooth',
      smoothScrolling: true,
      bracketPairColorization: { enabled: true },
    });

    editorRef.current = editor;
    registerMonacoEditor(filePath, editor);

    // Apply saved highlight theme — always call so CSS vars drive chrome colors
    buildMonacoThemeData(getActiveHighlightTheme()).then(data => {
      monaco.editor.defineTheme('sai-dark', {
        base: data.base,
        inherit: true,
        rules: data.rules,
        colors: data.colors,
      });
      monaco.editor.setTheme('sai-dark');
    });

    editor.onDidChangeModelContent(() => {
      if (applyingExternalRef.current) return;
      setDirty(true);
      onDirtyChange?.(true);
      scheduleDecorationUpdate();
    });

    editor.onDidChangeCursorPosition(e => {
      setCursorPosition({ line: e.position.lineNumber, column: e.position.column });
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      handleSave();
    });

    if (initialLine) {
      editor.revealLineInCenter(initialLine);
      editor.setPosition({ lineNumber: initialLine, column: 1 });
      onLineRevealed?.();
    }

    editor.focus();
    fetchHeadContent();

    return () => {
      if (onContentChangeRef.current) {
        onContentChangeRef.current(filePath, editor.getValue());
      }
      unregisterMonacoEditor(filePath, editor);
      editor.dispose();
    };
  }, []);

  // Reflect EXTERNAL `content` prop changes (e.g. a hot-reload from disk) into the live
  // model. The editor is created once with the initial content; without this, a reloaded
  // `content` prop would never reach the mounted editor and the view would stay stale.
  // Guard: skip when the model already matches (our own edits echoed back, or the initial
  // mount value); suppress the dirty flag since reloaded content equals what's on disk.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.getValue() === content) return;
    const model = editor.getModel();
    if (!model) return;
    applyingExternalRef.current = true;
    const view = editor.saveViewState();
    model.pushEditOperations(
      [],
      [{ range: model.getFullModelRange(), text: content }],
      () => null,
    );
    if (view) editor.restoreViewState(view);
    applyingExternalRef.current = false;
    setDirty(false);
    onDirtyChange?.(false);
    scheduleDecorationUpdate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  // Jump to line when initialLine changes (e.g. clicking a second file reference)
  useEffect(() => {
    if (initialLine && editorRef.current) {
      editorRef.current.revealLineInCenter(initialLine);
      editorRef.current.setPosition({ lineNumber: initialLine, column: 1 });
      editorRef.current.focus();
      onLineRevealed?.();
    }
  }, [initialLine]);

  // Listen for highlight theme changes and apply to Monaco
  useEffect(() => {
    const handler = (e: Event) => {
      const data = (e as CustomEvent).detail;
      monaco.editor.defineTheme('sai-dark', {
        base: data.base,
        inherit: true,
        rules: data.rules,
        colors: data.colors,
      });
      monaco.editor.setTheme('sai-dark');
    };
    window.addEventListener('sai-monaco-theme', handler);
    return () => window.removeEventListener('sai-monaco-theme', handler);
  }, []);

  // Apply font/minimap changes live without remounting
  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize, minimap: { enabled: minimap } });
  }, [fontSize, minimap]);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div ref={containerRef} style={{ flex: 1, overflow: 'hidden' }} />

      {/* Status Bar */}
      <div className="monaco-statusbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {dirty && <span className="monaco-dirty-dot" />}
          <span>{language}</span>
          {saveError && <span style={{ color: 'var(--red)' }}>Save failed</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span>Ln {cursorPosition.line}, Col {cursorPosition.column}</span>
          <span>UTF-8</span>
          {language === 'markdown' && onTogglePreview && (
            <button
              className="md-editor-preview-btn"
              onClick={onTogglePreview}
              title="Preview markdown (Ctrl+Shift+M)"
              aria-label="Preview"
            >
              Preview
            </button>
          )}
        </div>
      </div>

      <SharedStyle css={`
        .monaco-statusbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 16px;
          border-top: 1px solid var(--border-hairline);
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 11px;
          color: var(--text-muted);
          flex-shrink: 0;
          background: var(--surface-2);
        }
        .monaco-dirty-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--accent);
          flex-shrink: 0;
        }
        .md-editor-preview-btn {
          background: none;
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-sm);
          color: var(--text-muted);
          font-size: var(--text-sm);
          padding: 1px 8px;
          cursor: pointer;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
        }
        .md-editor-preview-btn:hover {
          background: var(--surface-4);
          color: var(--text);
        }
        .git-gutter-added {
          width: 3px !important;
          margin-left: 2px;
          background: #2ea043;
        }
        .git-gutter-modified {
          width: 3px !important;
          margin-left: 2px;
          background: #1b81e5;
        }
        .git-gutter-deleted {
          width: 0 !important;
          height: 0 !important;
          margin-left: 2px;
          border-top: 4px solid transparent;
          border-bottom: 4px solid transparent;
          border-left: 4px solid #f85149;
          position: relative;
          top: 50%;
          transform: translateY(-50%);
        }
      `} />
    </div>
  );
}
