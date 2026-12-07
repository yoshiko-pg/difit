import { getFileExtension, getFileName } from '../../utils/fileUtils';

// Diff metadata: use generic language names (e.g. tsx -> typescript) for snapshots/comments.
const DIFF_EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  cpp: 'cpp',
  c: 'c',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  kt: 'kotlin',
  scala: 'scala',
  r: 'r',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  xml: 'xml',
  html: 'html',
  vue: 'html',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  tex: 'latex',
  vim: 'vim',
  ex: 'elixir',
  exs: 'elixir',
  heex: 'elixir',
  nix: 'nix',
  hs: 'haskell',
  lhs: 'haskell',
  clj: 'clojure',
  cljs: 'clojure',
  cljc: 'clojure',
  edn: 'clojure',
  gd: 'gdscript',
  groovy: 'groovy',
  gvy: 'groovy',
  gy: 'groovy',
  gsh: 'groovy',
  gradle: 'groovy',
};

// Prism syntax highlighting: use Prism language IDs (e.g. tsx -> tsx, scss -> css).
const PRISM_EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'css',
  html: 'html',
  vue: 'html',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  cpp: 'cpp',
  c: 'c',
  php: 'php',
  sql: 'sql',
  xml: 'xml',
  swift: 'swift',
  kt: 'kotlin',
  scala: 'scala',
  svelte: 'svelte',
  r: 'r',
  lua: 'lua',
  perl: 'perl',
  pl: 'perl',
  pm: 'perl',
  dockerfile: 'docker',
  makefile: 'makefile',
  gitignore: 'git',
  env: 'bash',
  conf: 'nginx',
  ini: 'ini',
  toml: 'toml',
  sol: 'solidity',
  vim: 'vim',
  dart: 'dart',
  cs: 'csharp',
  proto: 'protobuf',
  tf: 'hcl',
  tfvars: 'hcl',
  hcl: 'hcl',
  ex: 'elixir',
  exs: 'elixir',
  heex: 'elixir',
  nix: 'nix',
  hs: 'haskell',
  lhs: 'haskell',
  clj: 'clojure',
  cljs: 'clojure',
  cljc: 'clojure',
  edn: 'clojure',
  gd: 'gdscript',
  groovy: 'groovy',
  gvy: 'groovy',
  gy: 'groovy',
  gsh: 'groovy',
  gradle: 'groovy',
};

const PRISM_FILENAME_LANGUAGE_MAP: Record<string, string> = {
  dockerfile: 'docker',
  makefile: 'makefile',
  '.gitignore': 'git',
  '.env': 'bash',
  '.bashrc': 'bash',
  '.zshrc': 'bash',
  '.bash_profile': 'bash',
  '.profile': 'bash',
};

function getLanguageFromExtension(
  extension: string | null,
  map: Record<string, string>,
): string | undefined {
  if (!extension) return undefined;
  return map[extension.toLowerCase()];
}

export function getLanguageFromPath(filePath: string): string | undefined {
  return getLanguageFromExtension(getFileExtension(filePath), DIFF_EXTENSION_LANGUAGE_MAP);
}

export function getPrismLanguageFromFilename(filename: string): string {
  const basename = getFileName(filename).toLowerCase();
  const special = PRISM_FILENAME_LANGUAGE_MAP[basename];
  if (special) return special;
  return (
    getLanguageFromExtension(getFileExtension(filename), PRISM_EXTENSION_LANGUAGE_MAP) || 'text'
  );
}

// Additional component-style extensions that are not in PRISM_EXTENSION_LANGUAGE_MAP
// but still benefit from whole-file tokenization when supported.
const EXTRA_WHOLE_FILE_HIGHLIGHT_EXTENSIONS = new Set(['astro']);

/**
 * Whether a file is eligible for whole-file syntax highlighting.
 * Tokenizing the full file preserves multi-line state (block comments, doc comments,
 * template literals, and embedded SFC blocks) across diff lines. The line-count
 * limit is enforced separately once the file content is available (see useFileLevelTokens).
 */
export function isWholeFileHighlightExtension(filePath: string): boolean {
  if (getPrismLanguageFromFilename(filePath) !== 'text') {
    return true;
  }
  const ext = getFileExtension(filePath);
  return ext != null && EXTRA_WHOLE_FILE_HIGHLIGHT_EXTENSIONS.has(ext);
}
